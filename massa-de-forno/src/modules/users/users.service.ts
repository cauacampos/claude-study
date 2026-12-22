import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
  UnauthorizedError,
} from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { BoundedMap, ipKey } from "../../http/rate-limit.js";
import { AuditService, maskIp } from "../audit/audit.service.js";
import {
  ROLES,
  type AuthUser,
  type Role,
  hashPassword,
  hashToken,
  newToken,
  verifyPassword,
} from "../../shared/auth.js";

/** Duração de um login: um turno de trabalho. */
export const SESSION_HOURS = 12;

/**
 * Limite de tentativas de login (contra força bruta), com "aparelho conhecido" (device
 * cookie da OWASP, adaptado ao token Bearer) para que errar de propósito não tranque o
 * usuário legítimo:
 *
 * - Sem aparelho conhecido:
 *   - usuário + IP: 5 falhas seguidas bloqueiam essa combinação por 15 min (bloqueio duro);
 *   - usuário (de qualquer IP): 10 falhas em 15 min bloqueiam os logins **sem** aparelho
 *     conhecido desse usuário;
 *   - IP: 20 falhas em 15 min bloqueiam o IP (maior porque a equipe sai pelo mesmo IP).
 * - Com aparelho conhecido (`deviceToken` devolvido num login certo daquele usuário, ainda
 *   válido): os limites de usuário + IP, usuário e IP não barram; vale usuário + aparelho:
 *   5 falhas seguidas dão 15 min de bloqueio desse aparelho e ele deixa de valer. As falhas
 *   feitas com aparelho também contam no contador do usuário (sem barrar o aparelho por isso).
 * - Aparelho bloqueado, token desconhecido, de outro usuário ou vencido: o token é ignorado
 *   e o login segue o caminho sem aparelho (nunca 429 só por causa do aparelho). Num login
 *   certo a API devolve um token novo e a tela troca o antigo.
 * - Mapa de falhas lotado só com bloqueios ativos: a falha nova não cabe e a tentativa leva
 *   429 (bloqueio ativo nunca é descartado; ver BoundedMap).
 * - A contagem por usuário (`u:`) de quem **existe** fica num mapa à parte, sem teto próprio
 *   (o tamanho é o número de usuários): lotar o mapa geral com nomes inventados não apaga a
 *   contagem do dono. Nomes que não existem continuam no mapa geral, com teto.
 */
export const LOGIN_MAX_FAILURES = 5; // usuário + IP (sem aparelho) e usuário + aparelho
export const LOGIN_MAX_FAILURES_PER_USER = 10;
export const LOGIN_MAX_FAILURES_PER_IP = 20;
export const LOGIN_LOCK_MINUTES = 15;
/** Aparelhos conhecidos guardados por usuário (os mais antigos saem). */
export const MAX_DEVICES_PER_USER = 10;
/** Validade de um aparelho conhecido (depois disso, o próximo login certo gera outro). */
export const DEVICE_TTL_DAYS = 30;

/**
 * Hash fictício (de uma senha aleatória descartada) usado quando o usuário não existe:
 * o login gasta o mesmo tempo do scrypt e não revela pela demora quais usuários existem.
 */
const DUMMY_PASSWORD_HASH =
  "scrypt$66baa0e55d193b4f31399ac44f996752$d2d79e46dc88f1dc48aca3b1b07f3409c256841ab50adb85ea68afa79f29782d4dc8ce63c71c5cbe184f23532494345f26e7497f375a46e4a8cb56de18369b33";

const LOCK_MS = LOGIN_LOCK_MINUTES * 60_000;
const DEVICE_TTL_MS = DEVICE_TTL_DAYS * 24 * 3600_000;

interface FailureEntry {
  count: number;
  /** Início da janela de 15 min desta contagem. */
  firstAt: number;
  lockedUntil: number;
}

const password = z.string().min(6, "A senha precisa ter ao menos 6 caracteres");

export const createUserSchema = z.object({
  name: z.string().trim().min(1),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,30}$/, "Usuário: 3 a 30 letras minúsculas, números, ponto, hífen ou _"),
  password,
  role: z.enum(ROLES),
});

/** Primeiro acesso: o perfil é sempre dono (um "role" enviado é ignorado). */
export const setupSchema = createUserSchema.omit({ role: true });

export const updateUserSchema = z.object({
  name: z.string().trim().min(1).optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
  password: password.optional(),
});

export const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(40),
  password: z.string().min(1).max(200),
  /** Aparelho conhecido: o `deviceToken` recebido no último login certo deste usuário. */
  deviceToken: z.string().max(100).optional(),
});

export interface LoginResult {
  token: string;
  expiresAt: string;
  user: User;
  /** Guarde e mande no próximo login deste usuário (aparelho conhecido). */
  deviceToken: string;
}

export const changePasswordSchema = z.object({
  currentPassword: z.string(),
  newPassword: password,
  /** Aparelho atual: o único aparelho conhecido que continua valendo depois da troca. */
  deviceToken: z.string().max(100).optional(),
});

/** Rede (IP, ou faixa /64 no IPv6) com o login bloqueado por muitas falhas (ver `LOGIN_MAX_FAILURES_PER_IP`). */
export interface BlockedNetwork {
  ip: string;
  lockedUntil: string;
  /** É a rede de quem está vendo (provavelmente o Wi-Fi do restaurante). */
  current: boolean;
}

export const unblockNetworkSchema = z.object({ ip: z.string().trim().min(1).max(64) });

/**
 * Contas que só o dono cria, edita, troca a senha, desativa ou desbloqueia: dono e gerente.
 * O gerente cuida de caixa, garçom e cozinha.
 */
export const OWNER_MANAGED_ROLES: Role[] = ["dono", "gerente"];

/** Login aberto (token) para a rota de setup/login entregar no corpo e no cookie. */
export interface Session {
  token: string;
  expiresAt: string;
}

export interface User extends AuthUser {
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export class UsersService {
  /**
   * Falhas de login e aparelhos conhecidos ficam em memória: zeram quando o servidor
   * reinicia (aceitável para um servidor só; o objetivo é frear a força bruta, não guardar
   * histórico). Os dois mapas têm teto de chaves; nas falhas, bloqueio ativo nunca sai
   * para abrir espaço (ver BoundedMap). A contagem por usuário de quem existe fica fora do
   * teto, em `userFailures`.
   */
  private readonly loginFailures: BoundedMap<FailureEntry>;
  /** Contagem `u:<username>` dos usuários que existem (ver LOGIN_*; nunca é descartada). */
  private readonly userFailures = new Map<string, FailureEntry>();
  /** hash do deviceToken -> usuário (username) e quando foi emitido. */
  private readonly devices: BoundedMap<{ username: string; issuedAt: number }>;
  private readonly now: () => number;
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    /**
     * `now` injetável para os testes não precisarem esperar o bloqueio passar; `maxKeys`
     * (teto dos mapas em memória) menor nos testes para lotar o mapa rápido.
     */
    opts: { now?: () => number; maxKeys?: number; audit?: AuditService } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.audit = opts.audit ?? new AuditService(db);
    this.loginFailures = new BoundedMap<FailureEntry>(opts.maxKeys, {
      expired: (v, now) => v.lockedUntil <= now && now - v.firstAt > LOCK_MS,
      locked: (v, now) => v.lockedUntil > now,
    });
    this.devices = new BoundedMap(opts.maxKeys, { expired: (v, now) => now - v.issuedAt > DEVICE_TTL_MS });
  }

  list(): User[] {
    return (this.db.prepare("SELECT * FROM users ORDER BY name").all() as Row[]).map(toUser);
  }

  get(id: number): User {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Usuário", id);
    return toUser(row);
  }

  hasAnyUser(): boolean {
    return !!this.db.prepare("SELECT 1 FROM users LIMIT 1").get();
  }

  /**
   * Primeiro acesso: cria o usuário dono quando ainda não existe nenhum usuário.
   * Depois disso, novos usuários só são criados por dono/gerente.
   */
  setup(input: z.input<typeof setupSchema>): User {
    if (this.hasAnyUser()) throw new AppError("O sistema já foi configurado; faça login", 409);
    return transaction(this.db, () => {
      const user = this.insert({ ...setupSchema.parse(input), role: "dono" });
      this.audit.record({ userId: user.id, action: "usuario.criar", entity: "usuario", entityId: user.id, details: { role: "dono", setup: true } });
      return user;
    });
  }

  create(input: z.input<typeof createUserSchema>, actor: AuthUser): User {
    const data = createUserSchema.parse(input);
    assertCanManage(actor, data.role);
    return transaction(this.db, () => {
      const user = this.insert(data);
      this.audit.record({ userId: actor.id, action: "usuario.criar", entity: "usuario", entityId: user.id, details: { role: data.role } });
      return user;
    });
  }

  /**
   * Edita nome, perfil, situação ou senha. Conta de dono ou gerente (antes ou depois da
   * mudança) só o dono altera. Cada mudança entra na trilha de auditoria (sem o nome).
   */
  update(id: number, input: z.input<typeof updateUserSchema>, actor: AuthUser): User {
    const d = updateUserSchema.parse(input);
    const user = this.get(id);
    assertCanManage(actor, user.role);
    if (d.role) assertCanManage(actor, d.role);
    if (id === actor.id && (d.active === false || (d.role && d.role !== user.role))) {
      throw new AppError("Você não pode desativar nem mudar o perfil do seu próprio usuário");
    }
    return transaction(this.db, () => {
      this.db
        .prepare("UPDATE users SET name = ?, role = ?, active = ?, password_hash = COALESCE(?, password_hash), updated_at = ? WHERE id = ?")
        .run(
          d.name ?? user.name,
          d.role ?? user.role,
          (d.active ?? user.active) ? 1 : 0,
          d.password ? hashPassword(d.password) : null,
          nowIso(),
          id,
        );
      // Desativar ou redefinir a senha derruba os logins abertos e esquece os aparelhos
      // conhecidos desse usuário (quem sabia a senha antiga não ganha passe livre no limite).
      if (d.active === false || d.password) {
        this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(id);
        this.forgetDevices(user.username);
      }
      const log = (action: Parameters<AuditService["record"]>[0]["action"], details?: Record<string, unknown>) =>
        this.audit.record({ userId: actor.id, action, entity: "usuario", entityId: id, details });
      if (d.name !== undefined && d.name !== user.name) log("usuario.editar", { fields: ["name"] });
      if (d.role && d.role !== user.role) log("usuario.perfil", { from: user.role, to: d.role });
      if (d.active !== undefined && d.active !== user.active) log(d.active ? "usuario.ativar" : "usuario.desativar");
      if (d.password) log("usuario.senha");
      return this.get(id);
    });
  }

  /**
   * Troca a própria senha. Derruba as outras sessões do usuário (outro aparelho, alguém que
   * sabia a senha antiga) e mantém a atual (`currentToken`), para ele não cair da tela.
   * Dos aparelhos conhecidos, fica só o atual (`deviceToken` do corpo, se vier e for dele).
   */
  changeOwnPassword(actor: AuthUser, input: z.input<typeof changePasswordSchema>, currentToken?: string): void {
    const d = changePasswordSchema.parse(input);
    const row = this.db.prepare("SELECT password_hash FROM users WHERE id = ?").get(actor.id) as Row;
    if (!verifyPassword(d.currentPassword, row.password_hash)) throw new AppError("Senha atual incorreta");
    transaction(this.db, () => {
      this.db
        .prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
        .run(hashPassword(d.newPassword), nowIso(), actor.id);
      this.db
        .prepare("DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?")
        .run(actor.id, currentToken ? hashToken(currentToken) : "");
    });
    this.forgetDevices(actor.username, d.deviceToken ? hashToken(d.deviceToken) : undefined);
  }

  /** Esquece os aparelhos conhecidos do usuário (menos `keepHash`, se for dele). */
  private forgetDevices(username: string, keepHash?: string): void {
    const mine = [...this.devices.entries()].filter(([k, v]) => v.username === username && k !== keepHash);
    for (const [k] of mine) this.devices.delete(k);
  }

  /**
   * Confere usuário e senha e devolve um token válido por SESSION_HOURS horas, mais um
   * `deviceToken` novo (aparelho conhecido). `ip` = de onde veio a tentativa (já agrupado,
   * ver `clientIp`).
   */
  login(input: z.input<typeof loginSchema>, ip = "desconhecido"): LoginResult {
    const d = loginSchema.parse(input);
    const now = this.now();
    const stale = (v: FailureEntry) => v.lockedUntil <= now && now - v.firstAt > LOCK_MS;
    this.loginFailures.pruneEvery(now, stale);
    // Mapa dos usuários que existem: pequeno (um por usuário), a faxina é barata.
    for (const [k, v] of this.userFailures) if (stale(v)) this.userFailures.delete(k);

    // Aparelho conhecido só vale se o token é deste usuário, está dentro da validade e o par
    // usuário + aparelho não está bloqueado. Fora isso o token é ignorado (caminho comum,
    // sem aparelho): nunca 429 só por causa do aparelho.
    const deviceHash = d.deviceToken ? hashToken(d.deviceToken) : null;
    const deviceKey = deviceHash ? `d:${d.username}|${deviceHash}` : null;
    const device = deviceHash ? this.devices.get(deviceHash) : undefined;
    const knownDevice =
      !!device &&
      device.username === d.username &&
      now - device.issuedAt <= DEVICE_TTL_MS &&
      !this.isLocked(deviceKey!, now);

    const userIpKey = `ui:${d.username}|${ip}`;
    const userKey = `u:${d.username}`;
    const ipKey = `ip:${ip}`;
    // Bloqueado: recusa antes de conferir a senha (nem a senha certa entra até passar o prazo).
    if (!knownDevice) this.assertNotLocked(userIpKey, userKey, ipKey);

    const row = this.db.prepare("SELECT * FROM users WHERE username = ?").get(d.username) as Row | undefined;
    // Usuário inexistente também roda o scrypt (contra um hash fictício): mesma demora.
    const ok = verifyPassword(d.password, row?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!row || !ok) {
      if (knownDevice) {
        // 5 falhas neste aparelho: bloqueia 15 min e o aparelho perde a validade.
        if (this.registerFailure(deviceKey!, LOGIN_MAX_FAILURES)) this.devices.delete(deviceHash!);
        // Conta também no usuário (pega o ataque espalhado), mas isso não barra o aparelho.
        this.registerFailure(userKey, LOGIN_MAX_FAILURES_PER_USER);
      } else {
        this.registerFailure(userIpKey, LOGIN_MAX_FAILURES);
        this.registerFailure(userKey, LOGIN_MAX_FAILURES_PER_USER);
        this.registerFailure(ipKey, LOGIN_MAX_FAILURES_PER_IP);
      }
      // Mesma mensagem para usuário inexistente e senha errada: não revela quais usuários existem.
      throw new UnauthorizedError("Usuário ou senha inválidos");
    }
    if (row.active !== 1) throw new UnauthorizedError("Usuário desativado");
    // Acertou: zera as falhas "seguidas" (usuário + IP, usuário + aparelho válido). O contador
    // do usuário (qualquer IP) não zera: senão um acerto do dono liberaria o ataque distribuído.
    this.deleteFailure(userIpKey);
    if (knownDevice) this.deleteFailure(deviceKey!);
    const deviceToken = this.issueDevice(d.username, knownDevice ? deviceHash : null, now);

    const { token, expiresAt } = this.startSession(row.id);
    return { token, expiresAt, user: this.get(row.id), deviceToken };
  }

  /**
   * Abre um login de SESSION_HOURS horas para o usuário (login certo, ou o dono logo depois
   * do primeiro acesso). Grava só o hash do token e apaga as sessões vencidas.
   */
  startSession(userId: number): Session {
    const token = newToken();
    const nowDate = new Date();
    const expiresAt = new Date(nowDate.getTime() + SESSION_HOURS * 3600_000).toISOString();
    transaction(this.db, () => {
      // Faxina: sessões vencidas não servem para nada e não devem ficar guardadas.
      this.purgeExpiredSessions(nowDate.toISOString());
      this.db
        .prepare("INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .run(hashToken(token), userId, nowDate.toISOString(), expiresAt);
      this.db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(nowDate.toISOString(), userId);
    });
    return { token, expiresAt };
  }

  /** Apaga as sessões vencidas (no login e na faxina diária da retenção). Devolve quantas. */
  purgeExpiredSessions(nowIsoValue: string = nowIso()): number {
    return Number(this.db.prepare("DELETE FROM auth_sessions WHERE expires_at < ?").run(nowIsoValue).changes);
  }

  /**
   * Desbloqueia o login de um usuário (dono/gerente): limpa as falhas e bloqueios por
   * usuário, usuário + IP e usuário + aparelho. O bloqueio de um IP inteiro não é dele e
   * fica; quem tem aparelho conhecido já passa por cima dele. Conta de dono ou gerente: só
   * o dono. Entra na trilha de auditoria (quem desbloqueou e quando).
   */
  unlock(id: number, actor: AuthUser): void {
    const user = this.get(id);
    assertCanManage(actor, user.role);
    const prefixes = [`u:${user.username}`, `ui:${user.username}|`, `d:${user.username}|`];
    const keys = [...this.loginFailures.entries(), ...this.userFailures.entries()]
      .map(([k]) => k)
      .filter((k) => k === prefixes[0] || prefixes.slice(1).some((p) => k.startsWith(p)));
    for (const k of keys) this.deleteFailure(k);
    this.audit.record({ userId: actor.id, action: "usuario.desbloquear", entity: "usuario", entityId: id });
  }

  /**
   * Redes com o login bloqueado agora (20 falhas em 15 min do mesmo IP, com qualquer nome de
   * usuário). Só dono/gerente veem (rota em `users.routes.ts`); o IP serve só para a gestão
   * reconhecer a rede do restaurante e liberá-la.
   */
  listBlockedNetworks(currentIp?: string): BlockedNetwork[] {
    const now = this.now();
    return [...this.loginFailures.entries()]
      .filter(([k, v]) => k.startsWith("ip:") && v.lockedUntil > now)
      .map(([k, v]) => ({
        ip: k.slice(3),
        lockedUntil: new Date(v.lockedUntil).toISOString(),
        current: currentIp !== undefined && k.slice(3) === currentIp,
      }))
      .sort((a, b) => a.lockedUntil.localeCompare(b.lockedUntil));
  }

  /**
   * Libera o login de uma rede (dono/gerente): limpa o bloqueio do IP e os bloqueios de
   * usuário + IP dessa rede. Não mexe nos bloqueios por usuário (de qualquer rede): esses
   * saem pelo desbloqueio do usuário (`unlock`). Mesma regra do `unlock`: o bloqueio usuário +
   * IP de uma conta de dono ou gerente só sai se quem libera é dono. Rede sem bloqueio: 404.
   * Entra na trilha de auditoria com o IP mascarado (`maskIp`: IPv4 sem o último número).
   */
  unblockNetwork(input: z.input<typeof unblockNetworkSchema>, actor: AuthUser): void {
    const raw = unblockNetworkSchema.parse(input).ip;
    // Aceita o valor da lista (IPv4 ou "xxxx:xxxx:xxxx:xxxx::/64") ou um IP em outro formato.
    const ip = ipKey(raw.replace(/\/64$/, ""));
    if (!this.isLocked(`ip:${ip}`, this.now())) throw new AppError("Essa rede não está bloqueada", 404);
    const owners =
      actor.role === "dono"
        ? new Set<string>()
        : new Set(
            (this.db.prepare("SELECT username FROM users WHERE role IN ('dono','gerente')").all() as Row[]).map(
              (r) => r.username,
            ),
          );
    const keys = [...this.loginFailures.entries()]
      .map(([k]) => k)
      .filter(
        (k) =>
          k === `ip:${ip}` ||
          (k.startsWith("ui:") && k.endsWith(`|${ip}`) && !owners.has(k.slice(3, k.length - ip.length - 1))),
      );
    for (const k of keys) this.deleteFailure(k);
    this.audit.record({ userId: actor.id, action: "rede.liberar", entity: "rede", details: { network: maskIp(ip) } });
  }

  logout(token: string): void {
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(hashToken(token));
  }

  /**
   * GET /auth/session: o usuário do token, ou null se não há login válido (sem token, token
   * inválido, vencido ou usuário desativado). Nunca lança 401.
   */
  sessionUser(token: string | null): User | null {
    if (!token) return null;
    try {
      return this.get(this.authenticate(token).id);
    } catch (err) {
      if (err instanceof UnauthorizedError) return null;
      throw err;
    }
  }

  /** Descobre o usuário dono do token (usado em toda requisição autenticada). */
  authenticate(token: string): AuthUser {
    const row = this.db
      .prepare(
        `SELECT u.id, u.name, u.username, u.role, u.active, s.expires_at FROM auth_sessions s
         JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
      )
      .get(hashToken(token)) as Row | undefined;
    if (!row || row.active !== 1) throw new UnauthorizedError("Login inválido; entre novamente");
    if (row.expires_at < nowIso()) {
      this.logout(token);
      throw new UnauthorizedError("Login expirado; entre novamente");
    }
    return { id: row.id, name: row.name, username: row.username, role: row.role };
  }

  private isLocked(key: string, now: number): boolean {
    return (this.getFailure(key)?.lockedUntil ?? 0) > now;
  }

  /** Falhas da chave: `u:` de usuário que existe fica em `userFailures`; o resto, no mapa com teto. */
  private getFailure(key: string): FailureEntry | undefined {
    return this.userFailures.get(key) ?? this.loginFailures.get(key);
  }

  /** Grava a falha. false = mapa com teto lotado só de bloqueios (ver BoundedMap). */
  private setFailure(key: string, entry: FailureEntry, now: number): boolean {
    if (key.startsWith("u:") && this.db.prepare("SELECT 1 FROM users WHERE username = ?").get(key.slice(2))) {
      this.userFailures.set(key, entry);
      this.loginFailures.delete(key); // contagem de antes de o usuário existir passa para cá
      return true;
    }
    return this.loginFailures.set(key, entry, now);
  }

  private deleteFailure(key: string): void {
    this.userFailures.delete(key);
    this.loginFailures.delete(key);
  }

  private assertNotLocked(...keys: string[]): void {
    const now = this.now();
    const lockedUntil = Math.max(0, ...keys.map((k) => this.getFailure(k)?.lockedUntil ?? 0));
    if (lockedUntil > now) {
      const seconds = Math.ceil((lockedUntil - now) / 1000);
      const minutes = Math.ceil(seconds / 60);
      throw new TooManyRequestsError(`Muitas tentativas. Tente de novo em ${minutes} min.`, seconds);
    }
  }

  /**
   * Conta uma falha na janela de 15 min; ao chegar em `max`, bloqueia por LOGIN_LOCK_MINUTES.
   * Devolve true quando esta falha causou o bloqueio. Mapa lotado só de bloqueios ativos
   * (a chave nova não cabe): a tentativa é recusada com 429.
   */
  private registerFailure(key: string, max: number): boolean {
    const now = this.now();
    const prev = this.getFailure(key);
    const fresh = !prev || now - prev.firstAt > LOCK_MS;
    const count = fresh ? 1 : prev.count + 1;
    const locks = count >= max;
    const entry = locks
      ? { count: 0, firstAt: now, lockedUntil: now + LOCK_MS }
      : { count, firstAt: fresh ? now : prev.firstAt, lockedUntil: prev?.lockedUntil ?? 0 };
    if (!this.setFailure(key, entry, now)) {
      throw new TooManyRequestsError(
        `Muitas tentativas. Tente de novo em ${LOGIN_LOCK_MINUTES} min.`,
        LOGIN_LOCK_MINUTES * 60,
      );
    }
    return locks;
  }

  /** Gera um deviceToken novo para o usuário (troca o anterior, se veio um válido). */
  private issueDevice(username: string, previousHash: string | null, now: number): string {
    if (previousHash) this.devices.delete(previousHash);
    const mine = [...this.devices.entries()].filter(([, v]) => v.username === username);
    // Muitos aparelhos do mesmo usuário: o mais antigo deixa de valer.
    for (const [k] of mine.slice(0, Math.max(0, mine.length - MAX_DEVICES_PER_USER + 1))) this.devices.delete(k);
    const token = newToken();
    this.devices.set(hashToken(token), { username, issuedAt: now }, now);
    return token;
  }

  private insert(d: z.infer<typeof createUserSchema>): User {
    if (this.db.prepare("SELECT 1 FROM users WHERE username = ?").get(d.username)) {
      throw new AppError(`O usuário "${d.username}" já existe`, 409);
    }
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO users (name, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(d.name, d.username, hashPassword(d.password), d.role, now, now);
    return this.get(Number(lastInsertRowid));
  }
}

function toUser(r: Row): User {
  // password_hash nunca sai daqui
  return {
    id: r.id,
    name: r.name,
    username: r.username,
    role: r.role,
    active: r.active === 1,
    lastLoginAt: r.last_login_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Conta de dono ou gerente (OWNER_MANAGED_ROLES): só o dono cria, altera ou desbloqueia. */
function assertCanManage(actor: AuthUser, targetRole: Role): void {
  if (OWNER_MANAGED_ROLES.includes(targetRole) && actor.role !== "dono") {
    throw new ForbiddenError("Só o dono cria ou altera contas de dono e gerente");
  }
}
