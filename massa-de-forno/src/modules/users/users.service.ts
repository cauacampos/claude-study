import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError, ForbiddenError, NotFoundError, UnauthorizedError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import {
  ROLES,
  type AuthUser,
  hashPassword,
  hashToken,
  newToken,
  verifyPassword,
} from "../../shared/auth.js";

/** Duração de um login: um turno de trabalho. */
export const SESSION_HOURS = 12;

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
  username: z.string().trim().toLowerCase().min(1),
  password: z.string().min(1),
});

export const changePasswordSchema = z.object({ currentPassword: z.string(), newPassword: password });

export interface User extends AuthUser {
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export class UsersService {
  constructor(private readonly db: Database) {}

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
    return this.insert({ ...setupSchema.parse(input), role: "dono" });
  }

  create(input: z.input<typeof createUserSchema>, actor: AuthUser): User {
    const data = createUserSchema.parse(input);
    if (data.role === "dono" && actor.role !== "dono") throw new ForbiddenError("Só o dono cria outro dono");
    return this.insert(data);
  }

  update(id: number, input: z.input<typeof updateUserSchema>, actor: AuthUser): User {
    const d = updateUserSchema.parse(input);
    const user = this.get(id);
    if ((user.role === "dono" || d.role === "dono") && actor.role !== "dono") {
      throw new ForbiddenError("Só o dono altera usuários do tipo dono");
    }
    if (id === actor.id && (d.active === false || (d.role && d.role !== user.role))) {
      throw new AppError("Você não pode desativar nem mudar o perfil do seu próprio usuário");
    }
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
    // Desativar ou trocar a senha derruba os logins abertos desse usuário.
    if (d.active === false || d.password) this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(id);
    return this.get(id);
  }

  changeOwnPassword(actor: AuthUser, input: z.input<typeof changePasswordSchema>): void {
    const d = changePasswordSchema.parse(input);
    const row = this.db.prepare("SELECT password_hash FROM users WHERE id = ?").get(actor.id) as Row;
    if (!verifyPassword(d.currentPassword, row.password_hash)) throw new AppError("Senha atual incorreta");
    this.db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(hashPassword(d.newPassword), nowIso(), actor.id);
  }

  /** Confere usuário e senha e devolve um token válido por SESSION_HOURS horas. */
  login(input: z.input<typeof loginSchema>): { token: string; expiresAt: string; user: User } {
    const d = loginSchema.parse(input);
    const row = this.db.prepare("SELECT * FROM users WHERE username = ?").get(d.username) as Row | undefined;
    // Mesma mensagem para usuário inexistente e senha errada: não revela quais usuários existem.
    if (!row || !verifyPassword(d.password, row.password_hash)) throw new UnauthorizedError("Usuário ou senha inválidos");
    if (row.active !== 1) throw new UnauthorizedError("Usuário desativado");

    const token = newToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_HOURS * 3600_000).toISOString();
    this.db
      .prepare("INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(hashToken(token), row.id, now.toISOString(), expiresAt);
    this.db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now.toISOString(), row.id);
    return { token, expiresAt, user: this.get(row.id) };
  }

  logout(token: string): void {
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(hashToken(token));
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
