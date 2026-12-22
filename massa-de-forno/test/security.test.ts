import { test } from "node:test";
import assert from "node:assert/strict";
import { PASSWORD, startApi } from "./http-helpers.js";
import { deliver, setup } from "./helpers.js";
import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/services.js";
import express from "express";
import {
  DEVICE_TTL_DAYS,
  LOGIN_LOCK_MINUTES,
  LOGIN_MAX_FAILURES_PER_IP,
  LOGIN_MAX_FAILURES_PER_USER,
  UsersService,
} from "../src/modules/users/users.service.js";
import { BoundedMap, PRUNE_INTERVAL_MS, RateLimiter, ipKey } from "../src/http/rate-limit.js";
import { parseTrustProxy } from "../src/http/trust-proxy.js";
import { PUBLIC_INVALID_CODE_LIMIT, PUBLIC_TABLE_LIMIT } from "../src/modules/public/public.routes.js";
import { hashToken } from "../src/shared/auth.js";
import { CustomersService, STAFF_SEARCHES_PER_MINUTE } from "../src/modules/customers/customers.service.js";

/** Usuários com relógio controlado pelo teste (o bloqueio passa sem esperar 15 min). */
function usersWithClock() {
  const db = openDatabase(":memory:");
  let now = Date.parse("2026-12-22T12:00:00Z");
  const users = new UsersService(db, { now: () => now });
  const dono = users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  users.create({ name: "Ana", username: "ana", password: PASSWORD, role: "garcom" }, dono);
  return { db, users, advance: (ms: number) => (now += ms) };
}

const tooMany = (err: unknown) => {
  assert.equal((err as { status?: number }).status, 429);
  return true;
};

test("login: 5 falhas seguidas no mesmo usuário + IP bloqueiam essa combinação por 15 min", () => {
  const { users, advance } = usersWithClock();
  for (let i = 0; i < 5; i++) {
    assert.throws(() => users.login({ username: "dono", password: "errada" }, "10.0.0.1"), /Usuário ou senha inválidos/);
  }
  // Nem a senha certa entra deste IP
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.1"), /Muitas tentativas\. Tente de novo em 15 min\./);
  // De outro IP o dono entra (o bloqueio duro é usuário + IP)
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.2").token);
  // Outro usuário do mesmo IP também entra
  assert.ok(users.login({ username: "ana", password: PASSWORD }, "10.0.0.1").token);
  advance(10 * 60_000);
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.1"), /Tente de novo em 5 min/);
  advance(LOGIN_LOCK_MINUTES * 60_000);
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.1").token);
});

test("login: 10 falhas de IPs variados bloqueiam o usuário só para quem não tem aparelho conhecido", () => {
  const { users, advance } = usersWithClock();
  const { deviceToken } = users.login({ username: "dono", password: PASSWORD }, "10.0.0.1");
  assert.match(deviceToken, /^[\w-]{20,}$/);
  // Atacante espalhado: 10 IPs, 1 falha cada
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_USER; i++) {
    assert.throws(() => users.login({ username: "dono", password: "chute" }, `203.0.113.${i}`), /inválidos/);
  }
  // Sem aparelho conhecido: bloqueado, de qualquer IP
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.50"), tooMany);
  // Aparelho de outro usuário não vale para o dono
  const ana = users.login({ username: "ana", password: PASSWORD }, "10.0.0.1");
  assert.throws(() => users.login({ username: "dono", password: PASSWORD, deviceToken: ana.deviceToken }, "10.0.0.1"), tooMany);
  // Token inventado também não
  assert.throws(() => users.login({ username: "dono", password: PASSWORD, deviceToken: "inventado-123" }, "10.0.0.1"), tooMany);
  // Com o aparelho conhecido o dono entra, e recebe um aparelho novo (o antigo é trocado)
  const ok = users.login({ username: "dono", password: PASSWORD, deviceToken }, "10.0.0.1");
  assert.ok(ok.token);
  assert.notEqual(ok.deviceToken, deviceToken);
  assert.throws(() => users.login({ username: "dono", password: PASSWORD, deviceToken }, "10.0.0.1"), tooMany);
  // O acerto do dono não zera o contador do usuário (senão liberaria o atacante)
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.51"), tooMany);
  advance(LOGIN_LOCK_MINUTES * 60_000 + 1);
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.51").token);
});

test("login: aparelho conhecido passa por cima do bloqueio de IP", () => {
  const { users } = usersWithClock();
  const { deviceToken } = users.login({ username: "ana", password: PASSWORD }, "10.0.0.9");
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
    assert.throws(() => users.login({ username: `robo${i}`, password: "x" }, "10.0.0.9"), /inválidos/);
  }
  assert.throws(() => users.login({ username: "ana", password: PASSWORD }, "10.0.0.9"), tooMany);
  assert.ok(users.login({ username: "ana", password: PASSWORD, deviceToken }, "10.0.0.9").token);
});

test("login: 5 falhas com o aparelho bloqueiam só o aparelho; o login segue pelo caminho comum, sem 429", () => {
  const { users } = usersWithClock();
  const { deviceToken } = users.login({ username: "ana", password: PASSWORD }, "10.0.0.1");
  for (let i = 0; i < 5; i++) {
    assert.throws(() => users.login({ username: "ana", password: "errada", deviceToken }, "10.0.0.1"), /inválidos/);
  }
  // Aparelho bloqueado: o token é ignorado e a senha certa entra pelo caminho comum (não 429)
  const again = users.login({ username: "ana", password: PASSWORD, deviceToken }, "10.0.0.1");
  assert.ok(again.token);
  assert.notEqual(again.deviceToken, deviceToken); // aparelho novo, a tela troca o antigo
  // As 5 falhas com aparelho contaram no usuário: mais 5 de IPs variados fecham os 10
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_USER - 5; i++) {
    assert.throws(() => users.login({ username: "ana", password: "chute" }, `203.0.113.${i}`), /inválidos/);
  }
  assert.throws(() => users.login({ username: "ana", password: PASSWORD }, "10.0.0.1"), tooMany);
  // O aparelho antigo não vale mais (bloqueio do usuário vale para ele); o novo passa
  assert.throws(() => users.login({ username: "ana", password: PASSWORD, deviceToken }, "10.0.0.1"), tooMany);
  assert.ok(users.login({ username: "ana", password: PASSWORD, deviceToken: again.deviceToken }, "10.0.0.1").token);
});

test("login: o contador do usuário bloquear não barra o aparelho conhecido que está errando", () => {
  const { users } = usersWithClock();
  const { deviceToken } = users.login({ username: "ana", password: PASSWORD }, "10.0.0.1");
  // Atacante espalhado fecha 9 das 10 falhas do usuário
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_USER - 1; i++) {
    assert.throws(() => users.login({ username: "ana", password: "chute" }, `203.0.113.${i}`), /inválidos/);
  }
  // A Ana erra 1 vez no aparelho dela: conta no usuário (chega a 10 e bloqueia quem não tem aparelho)...
  assert.throws(() => users.login({ username: "ana", password: "errei", deviceToken }, "10.0.0.1"), /inválidos/);
  assert.throws(() => users.login({ username: "ana", password: PASSWORD }, "10.0.0.2"), tooMany);
  // ...mas o aparelho dela continua entrando
  assert.ok(users.login({ username: "ana", password: PASSWORD, deviceToken }, "10.0.0.1").token);
});

test("login: token de aparelho inventado ou vencido é ignorado (sem 429 por causa dele)", () => {
  const { users, advance } = usersWithClock();
  assert.ok(users.login({ username: "ana", password: PASSWORD, deviceToken: "inventado-123" }, "10.0.0.1").token);
  const { deviceToken } = users.login({ username: "ana", password: PASSWORD }, "10.0.0.1");
  advance((DEVICE_TTL_DAYS + 1) * 24 * 3600_000);
  // Vencido: as falhas contam no caminho comum (usuário + IP) e bloqueiam esta combinação
  for (let i = 0; i < 5; i++) {
    assert.throws(() => users.login({ username: "ana", password: "errada", deviceToken }, "10.0.0.1"), /inválidos/);
  }
  assert.throws(() => users.login({ username: "ana", password: PASSWORD, deviceToken }, "10.0.0.1"), tooMany);
  assert.ok(users.login({ username: "ana", password: PASSWORD, deviceToken }, "10.0.0.2").token);
});

test("aparelhos conhecidos: redefinir a senha ou desativar apaga; trocar a própria mantém só o atual", () => {
  const { users } = usersWithClock();
  const dono = users.authenticate(users.login({ username: "dono", password: PASSWORD }, "10.0.0.1").token);
  const anaId = users.list().find((u) => u.username === "ana")!.id;
  /** Fecha o contador do usuário: sem aparelho válido, a Ana leva 429. */
  const lockUser = () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES_PER_USER; i++) {
      assert.throws(() => users.login({ username: "ana", password: "chute" }, `203.0.113.${i}`));
    }
  };
  const unlock = () => users.unlock(anaId, dono);

  // Gestor redefine a senha: o aparelho antigo deixa de valer
  let dev = users.login({ username: "ana", password: PASSWORD }, "10.0.0.1").deviceToken;
  users.update(anaId, { password: "nova-senha-1" }, dono);
  lockUser();
  assert.throws(() => users.login({ username: "ana", password: "nova-senha-1", deviceToken: dev }, "10.0.0.1"), tooMany);
  unlock();

  // Gestor desativa (e depois reativa): o aparelho antigo também deixa de valer
  dev = users.login({ username: "ana", password: "nova-senha-1" }, "10.0.0.1").deviceToken;
  users.update(anaId, { active: false }, dono);
  users.update(anaId, { active: true }, dono);
  lockUser();
  assert.throws(() => users.login({ username: "ana", password: "nova-senha-1", deviceToken: dev }, "10.0.0.1"), tooMany);
  unlock();

  // A Ana troca a própria senha no aparelho B: o B continua valendo, o A não
  const a = users.login({ username: "ana", password: "nova-senha-1" }, "10.0.0.1").deviceToken;
  const b = users.login({ username: "ana", password: "nova-senha-1" }, "10.0.0.2");
  users.changeOwnPassword(users.authenticate(b.token), {
    currentPassword: "nova-senha-1",
    newPassword: "nova-senha-2",
    deviceToken: b.deviceToken,
  });
  lockUser();
  assert.throws(() => users.login({ username: "ana", password: "nova-senha-2", deviceToken: a }, "10.0.0.1"), tooMany);
  assert.ok(users.login({ username: "ana", password: "nova-senha-2", deviceToken: b.deviceToken }, "10.0.0.2").token);
});

test("bloqueio de login nunca sai do mapa lotado; só bloqueios no mapa = 429 para falha nova", () => {
  const db = openDatabase(":memory:");
  const now = Date.parse("2026-12-22T12:00:00Z");
  const users = new UsersService(db, { now: () => now, maxKeys: 5000 });
  users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  for (let i = 0; i < 5; i++) assert.throws(() => users.login({ username: "dono", password: "errada" }, "10.0.0.1"));
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.1"), tooMany);
  // Atacante lota o mapa com milhares de chaves inventadas (falhas sem bloqueio)
  const failures = (users as unknown as { loginFailures: BoundedMap<{ count: number; firstAt: number; lockedUntil: number }> })
    .loginFailures;
  for (let i = 0; i < 20_000; i++) failures.set(`ui:robo${i}|198.51.100.1`, { count: 1, firstAt: now, lockedUntil: 0 }, now);
  assert.equal(failures.size, 5000);
  // O bloqueio do dono continua
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.1"), tooMany);
  // Mapa só com bloqueios ativos: a falha nova não cabe e leva 429 (não 401 sem contar)
  for (let i = 0; i < 6000; i++) {
    failures.set(`ui:robo${i}|198.51.100.1`, { count: 0, firstAt: now, lockedUntil: now + 60_000 }, now);
  }
  assert.throws(() => users.login({ username: "novo", password: "x" }, "10.9.9.9"), tooMany);
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.1"), tooMany);
  // A senha certa de outro lugar não precisa gravar falha: entra
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.2").token);
});

test("login: desbloquear limpa os bloqueios do usuário (só dono/gerente; dono só pelo dono)", async () => {
  const api = await startApi();
  try {
    for (let i = 0; i < 5; i++) await api.call("POST", "/auth/login", { username: "caixa", password: "errada" });
    assert.equal((await api.call("POST", "/auth/login", { username: "caixa", password: PASSWORD })).status, 429);
    const caixaId = api.services.users.list().find((u) => u.username === "caixa")!.id;
    const donoId = api.services.users.list().find((u) => u.username === "dono")!.id;
    assert.equal((await (await api.as("garcom")).post(`/users/${caixaId}/unlock`)).status, 403);
    const gerente = await api.as("gerente");
    assert.equal((await gerente.post(`/users/${donoId}/unlock`)).status, 403);
    assert.equal((await gerente.post(`/users/${caixaId}/unlock`)).status, 204);
    assert.equal((await api.call("POST", "/auth/login", { username: "caixa", password: PASSWORD })).status, 200);
    assert.equal((await gerente.post("/users/9999/unlock")).status, 404);
  } finally {
    api.close();
  }
});

test("login: usuário com mais de 40 caracteres é recusado na validação", () => {
  const { users } = usersWithClock();
  assert.throws(() => users.login({ username: "x".repeat(41), password: "x" }, "10.0.0.1"), /too_big|40/);
});

test("login: usuário que não existe também é bloqueado, com a mesma mensagem", () => {
  const { users } = usersWithClock();
  for (let i = 0; i < 5; i++) {
    assert.throws(() => users.login({ username: "fantasma", password: "x" }, "10.0.0.1"), /Usuário ou senha inválidos/);
  }
  assert.throws(() => users.login({ username: "fantasma", password: "x" }, "10.0.0.1"), /Muitas tentativas/);
});

test("login: acertar a senha zera o contador do usuário", () => {
  const { users } = usersWithClock();
  for (let i = 0; i < 4; i++) assert.throws(() => users.login({ username: "dono", password: "errada" }, "10.0.0.1"));
  users.login({ username: "dono", password: PASSWORD }, "10.0.0.1");
  for (let i = 0; i < 4; i++) assert.throws(() => users.login({ username: "dono", password: "errada" }, "10.0.0.1"), /inválidos/);
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.1").token);
});

test("login: 20 falhas do mesmo IP (usuários variados) bloqueiam o IP", () => {
  const { users } = usersWithClock();
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
    assert.throws(() => users.login({ username: `tentativa${i}`, password: "x" }, "10.0.0.9"), /inválidos/);
  }
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.9"), /Muitas tentativas/);
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.1").token); // outro IP entra
});

test("redes bloqueadas: a gestão vê e libera a rede; bloqueio por usuário continua", () => {
  const { users, advance } = usersWithClock();
  const dono = users.list().find((u) => u.role === "dono")!;
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
    assert.throws(() => users.login({ username: `tentativa${i}`, password: "x" }, "10.0.0.9"), /inválidos/);
  }
  const [rede] = users.listBlockedNetworks("10.0.0.9");
  assert.equal(rede!.ip, "10.0.0.9");
  assert.equal(rede!.current, true);
  assert.equal(users.listBlockedNetworks("10.0.0.1")[0]!.current, false);
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.9"), /Muitas tentativas/);
  users.unblockNetwork({ ip: "10.0.0.9" }, dono);
  assert.deepEqual(users.listBlockedNetworks(), []);
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.9").token);
  // Rede sem bloqueio: 404. Bloqueio vencido some da lista sozinho.
  assert.throws(() => users.unblockNetwork({ ip: "10.0.0.9" }, dono), (e: { status?: number }) => e.status === 404);
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
    assert.throws(() => users.login({ username: `outra${i}`, password: "x" }, "10.0.0.7"));
  }
  advance(LOGIN_LOCK_MINUTES * 60_000 + 1);
  assert.deepEqual(users.listBlockedNetworks(), []);
  // Liberar a rede limpa usuário + IP dela, mas não o bloqueio do usuário (de qualquer rede).
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_USER; i++) {
    assert.throws(() => users.login({ username: "ana", password: "errada" }, `10.1.0.${i}`), /inválidos/);
  }
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
    assert.throws(() => users.login({ username: `x${i}`, password: "x" }, "10.0.0.5"));
  }
  users.unblockNetwork({ ip: "10.0.0.5" }, dono);
  assert.throws(() => users.login({ username: "ana", password: PASSWORD }, "10.0.0.5"), /Muitas tentativas/);
  assert.ok(users.login({ username: "dono", password: PASSWORD }, "10.0.0.5").token);
});

test("redes bloqueadas: gerente libera a rede, mas não o bloqueio usuário + IP do dono; IP em outro formato", () => {
  const { users } = usersWithClock();
  const dono = users.list().find((u) => u.role === "dono")!;
  const gerente = users.create({ name: "Gil", username: "gil", password: PASSWORD, role: "gerente" }, dono);
  const block = (ip: string) => {
    for (let i = 0; i < 5; i++) assert.throws(() => users.login({ username: "dono", password: "x" }, ip));
    for (let i = 0; i < 5; i++) assert.throws(() => users.login({ username: "ana", password: "x" }, ip));
    for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) assert.throws(() => users.login({ username: `z${i}`, password: "x" }, ip));
  };
  block("10.0.0.9");
  users.unblockNetwork({ ip: "::ffff:10.0.0.9" }, gerente); // IPv4 escrito como IPv6: mesma rede
  // IPv6: a faixa abreviada e em maiúsculas acha a mesma rede /64
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
    assert.throws(() => users.login({ username: `v${i}`, password: "x" }, ipKey("2001:db8::1")));
  }
  assert.equal(users.listBlockedNetworks()[0]!.ip, "2001:db8:0:0::/64");
  users.unblockNetwork({ ip: "2001:DB8::/64" }, gerente);
  assert.deepEqual(users.listBlockedNetworks(), []);
  assert.ok(users.login({ username: "ana", password: PASSWORD }, "10.0.0.9").token);
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.9"), /Muitas tentativas/);
  // Dono liberando a rede limpa também o dele (instância nova: o contador do dono, de
  // qualquer rede, já está perto do limite de 10)
  const outro = usersWithClock();
  const dono2 = outro.users.list().find((u) => u.role === "dono")!;
  for (let i = 0; i < 5; i++) assert.throws(() => outro.users.login({ username: "dono", password: "x" }, "10.0.0.8"));
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) assert.throws(() => outro.users.login({ username: `z${i}`, password: "x" }, "10.0.0.8"));
  outro.users.unblockNetwork({ ip: "10.0.0.8" }, dono2);
  assert.ok(outro.users.login({ username: "dono", password: PASSWORD }, "10.0.0.8").token);
});

test("redes bloqueadas pela API: só dono/gerente; mostra a rede de quem vê e libera", async () => {
  const api = await startApi();
  try {
    const gerente = await api.as("gerente");
    const garcom = await api.as("garcom");
    for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) {
      await api.call("POST", "/auth/login", { username: `tentativa${i}`, password: "x" });
    }
    assert.equal((await api.call("POST", "/auth/login", { username: "caixa", password: PASSWORD })).status, 429);
    assert.equal((await garcom.get("/users/blocked-networks")).status, 403);
    const list = await gerente.get("/users/blocked-networks");
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 1);
    assert.equal(list.body[0].current, true);
    assert.equal((await garcom.post("/users/blocked-networks/unblock", { ip: list.body[0].ip })).status, 403);
    assert.equal((await gerente.post("/users/blocked-networks/unblock", { ip: list.body[0].ip })).status, 204);
    assert.equal((await api.call("POST", "/auth/login", { username: "caixa", password: PASSWORD })).status, 200);
    assert.equal((await gerente.post("/users/blocked-networks/unblock", { ip: list.body[0].ip })).status, 404);
  } finally {
    api.close();
  }
});

test("login pela API: 429 com Retry-After depois de 5 senhas erradas", async () => {
  const api = await startApi();
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await api.call("POST", "/auth/login", { username: "garcom", password: "errada" })).status, 401);
    }
    const blocked = await api.call("POST", "/auth/login", { username: "garcom", password: PASSWORD });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, "Muitas tentativas. Tente de novo em 15 min.");
    assert.equal(blocked.headers.get("retry-after"), String(15 * 60));
  } finally {
    api.close();
  }
});

test("login: usuário inexistente também passa pelo scrypt (demora parecida)", () => {
  const { users } = usersWithClock();
  const time = (fn: () => void) => {
    const t = performance.now();
    try {
      fn();
    } catch {
      /* esperado */
    }
    return performance.now() - t;
  };
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const existing = median([0, 1, 2].map(() => time(() => users.login({ username: "ana", password: "errada" }, "a"))));
  const missing = median([0, 1, 2].map((i) => time(() => users.login({ username: `ninguem${i}`, password: "errada" }, "b"))));
  // Sem o hash fictício, o usuário inexistente responderia em ~0 ms (só a consulta ao banco).
  assert.ok(missing > existing * 0.3, `inexistente ${missing.toFixed(1)} ms x existente ${existing.toFixed(1)} ms`);
});

test("login apaga as sessões vencidas", () => {
  const s = createServices(openDatabase(":memory:"));
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const db = (s.users as unknown as { db: ReturnType<typeof openDatabase> }).db;
  db.prepare("INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    hashToken("velho"),
    dono.id,
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T12:00:00.000Z",
  );
  s.users.login({ username: "dono", password: PASSWORD });
  const left = db.prepare("SELECT token_hash FROM auth_sessions").all() as { token_hash: string }[];
  assert.equal(left.length, 1);
  assert.notEqual(left[0]!.token_hash, hashToken("velho"));
});

test("trocar a própria senha derruba as outras sessões e mantém a atual", async () => {
  const api = await startApi();
  try {
    const login = async () => (await api.call("POST", "/auth/login", { username: "garcom", password: PASSWORD })).body.token as string;
    const outroAparelho = await login();
    const atual = await login();
    const r = await api.call("POST", "/auth/me/password", { currentPassword: PASSWORD, newPassword: "nova-senha-1" }, atual);
    assert.equal(r.status, 204);
    assert.equal((await api.call("GET", "/auth/me", undefined, outroAparelho)).status, 401);
    assert.equal((await api.call("GET", "/auth/me", undefined, atual)).status, 200);
    const nova = await api.call("POST", "/auth/login", { username: "garcom", password: "nova-senha-1" });
    assert.equal(nova.status, 200);
  } finally {
    api.close();
  }
});

test("clientes: garçom/caixa só buscam com 3+ caracteres; dono/gerente listam tudo", async () => {
  const api = await startApi();
  try {
    api.services.customers.create({ name: "Ana Souza", phone: "11999990000" });
    api.services.customers.create({ name: "Bruno Lima" });
    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      for (const q of ["", "?q=an", "?q=%20%20an%20"]) {
        const r = await u.get(`/customers${q}`);
        assert.equal(r.status, 400, `${role} ${q}`);
        assert.equal(r.body.error, "Digite ao menos 3 letras ou números para buscar");
      }
      assert.deepEqual((await u.get("/customers?q=ana")).body.map((c: { name: string }) => c.name), ["Ana Souza"]);
      assert.equal((await u.get("/customers?q=999")).status, 200);
    }
    assert.equal((await (await api.as("gerente")).get("/customers")).body.length, 2);
    assert.equal((await (await api.as("dono")).get("/customers")).body.length, 2);
  } finally {
    api.close();
  }
});

test("pedidos: a cozinha não recebe telefone nem endereço do cliente", async () => {
  const api = await startApi();
  try {
    const p = api.services.products.create({ name: "Pizza", category: "pizzas", priceCents: 5000 });
    const garcom = await api.as("garcom");
    const cozinha = await api.as("cozinha");
    const order = await garcom.post("/orders", {
      type: "delivery",
      customerName: "Cliente Teste",
      customerPhone: "11900000000",
      deliveryAddress: "Rua Fictícia, 1",
      items: [{ productId: p.id }],
      send: true,
    });
    assert.equal(order.status, 201);
    const id = order.body.id;

    const seen = (await cozinha.get(`/orders/${id}`)).body;
    assert.equal(seen.customerName, "Cliente Teste");
    assert.equal(seen.customerPhone, null);
    assert.equal(seen.deliveryAddress, null);
    const inList = (await cozinha.get("/orders?status=ativos")).body.find((o: { id: number }) => o.id === id);
    assert.equal(inList.customerPhone, null);
    assert.equal(inList.deliveryAddress, null);
    const advanced = (await cozinha.post(`/orders/${id}/advance`)).body;
    assert.equal(advanced.customerPhone, null);
    const itemId = advanced.items[0].id;
    const item = (await cozinha.post(`/orders/${id}/items/${itemId}/advance`, { from: "em_preparo" })).body;
    assert.equal(item.deliveryAddress, null);

    // Quem atende ainda vê tudo
    const forWaiter = (await garcom.get(`/orders/${id}`)).body;
    assert.equal(forWaiter.customerPhone, "11900000000");
    assert.equal(forWaiter.deliveryAddress, "Rua Fictícia, 1");
  } finally {
    api.close();
  }
});

test("cabeçalhos de segurança; rotas logadas sem cache", async () => {
  const api = await startApi();
  try {
    const health = await api.call("GET", "/health");
    assert.equal(health.headers.get("x-powered-by"), null);
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.equal(health.headers.get("x-frame-options"), "DENY");
    assert.equal(health.headers.get("referrer-policy"), "no-referrer");
    assert.equal(health.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
    const tables = await (await api.as("dono")).get("/tables");
    assert.equal(tables.headers.get("cache-control"), "no-store");
    const login = await api.call("POST", "/auth/login", { username: "dono", password: PASSWORD });
    assert.equal(login.headers.get("cache-control"), "no-store");
  } finally {
    api.close();
  }
});

test("limitador em memória: passa do limite, espera a janela e libera", () => {
  let now = 0;
  const limiter = new RateLimiter({ limit: 3, windowMs: 60_000, now: () => now });
  assert.deepEqual([1, 2, 3].map(() => limiter.hit("ip")), [0, 0, 0]);
  assert.equal(limiter.hit("ip"), 60);
  assert.equal(limiter.hit("outro-ip"), 0);
  now += 60_000;
  assert.equal(limiter.hit("ip"), 0);
});

test("rotas públicas da mesa: pedidos por IP + código, código válido por IP + código, sem cache", async () => {
  const api = await startApi();
  try {
    api.services.tables.create({ number: 1, seats: 4 });
    api.services.tables.create({ number: 2, seats: 4 });
    const [qr1, qr2] = api.services.tables.listQrCodes().map((t) => t.qrToken) as [string, string];
    const mesa = await api.call("GET", `/public/tables/${qr1}`);
    assert.equal(mesa.headers.get("cache-control"), "no-store");
    // Pedidos inválidos também contam (quem martela a rota não escapa mandando lixo)
    for (let i = 0; i < 10; i++) {
      assert.equal((await api.call("POST", `/public/tables/${qr1}/orders`, { items: [] })).status, 400);
    }
    const blocked = await api.call("POST", `/public/tables/${qr1}/orders`, { items: [] });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, "Muitos pedidos seguidos. Aguarde um minuto ou chame o garçom.");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.equal(blocked.headers.get("cache-control"), "no-store");
    // Consultar a mesa ainda funciona; o cardápio tem limite à parte
    assert.equal((await api.call("GET", `/public/tables/${qr1}/orders?ids=1`)).status, 200);
    assert.equal((await api.call("GET", "/public/menu")).status, 200);

    // Código válido: 120 por minuto por IP + código (já foram 13 na mesa 1)
    for (let i = 13; i < PUBLIC_TABLE_LIMIT.limit; i++) await api.call("GET", `/public/tables/${qr1}`);
    const many = await api.call("GET", `/public/tables/${qr1}`);
    assert.equal(many.status, 429);
    assert.match(many.body.error, /Aguarde um minuto/);
    // A outra mesa (outro código) continua
    assert.equal((await api.call("GET", `/public/tables/${qr2}`)).status, 200);
  } finally {
    api.close();
  }

  const api2 = await startApi();
  try {
    api2.services.tables.create({ number: 1, seats: 4 });
    const qr = api2.services.tables.listQrCodes()[0]!.qrToken;
    // Quem tenta adivinhar códigos: só as respostas 404 contam; passou do limite, 429 em tudo
    // Formato errado (link cortado, token gigante) também é 404 e conta
    assert.equal((await api2.call("GET", `/public/tables/${"a".repeat(500)}`)).status, 404);
    for (let i = 1; i < PUBLIC_INVALID_CODE_LIMIT.limit; i++) {
      assert.equal((await api2.call("GET", `/public/tables/codigo-chutado-${i}`)).status, 404);
    }
    const r = await api2.call("GET", "/public/tables/codigo-chutado-x");
    assert.equal(r.status, 429);
    assert.match(r.body.error, /Aguarde um minuto/);
    // Até o código certo leva 429 (senão a diferença 404 x 429 entregaria o acerto)
    assert.equal((await api2.call("GET", `/public/tables/${qr}`)).status, 429);
    // Outro aparelho (IP repassado pelo proxy local) não é afetado
    const other = await fetch(`${api2.base}/public/tables/${qr}`, { headers: { "x-forwarded-for": "198.51.100.7" } });
    assert.equal(other.status, 200);
  } finally {
    api2.close();
  }
});

test("rotas públicas: código válido em uso não gasta o limite de códigos inválidos", async () => {
  const api = await startApi();
  try {
    api.services.tables.create({ number: 1, seats: 4 });
    const qr = api.services.tables.listQrCodes()[0]!.qrToken;
    for (let i = 0; i < PUBLIC_INVALID_CODE_LIMIT.limit + 5; i++) {
      assert.equal((await api.call("GET", `/public/tables/${qr}/orders?ids=`)).status, 200);
    }
  } finally {
    api.close();
  }
});

test("TRUST_PROXY: padrão loopback; true vira loopback; false/0, número e lista de IPs", () => {
  assert.equal(parseTrustProxy(undefined), "loopback");
  assert.equal(parseTrustProxy(""), "loopback");
  assert.equal(parseTrustProxy("true"), "loopback");
  assert.equal(parseTrustProxy("TRUE"), "loopback");
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("0"), false);
  assert.equal(parseTrustProxy("2"), 2);
  assert.deepEqual(parseTrustProxy("10.0.0.1, 10.0.0.0/8,::1"), ["10.0.0.1", "10.0.0.0/8", "::1"]);
  assert.throws(() => parseTrustProxy("nginx"), /TRUST_PROXY inválido/);
  assert.throws(() => parseTrustProxy("10.0.0.0/99"), /TRUST_PROXY inválido/);
});

test("TRUST_PROXY loopback: X-Forwarded-For de conexão que não é local é ignorado", () => {
  const app = express();
  app.set("trust proxy", parseTrustProxy(undefined));
  const ipOf = (remoteAddress: string) => {
    const req = Object.create(app.request) as express.Request & Record<string, unknown>;
    Object.assign(req, {
      app,
      headers: { "x-forwarded-for": "6.6.6.6" },
      socket: { remoteAddress },
      connection: { remoteAddress },
    });
    return req.ip;
  };
  assert.equal(ipOf("203.0.113.5"), "203.0.113.5"); // de fora: o header não vale
  assert.equal(ipOf("127.0.0.1"), "6.6.6.6"); // proxy do Vite na mesma máquina: vale
  assert.equal(ipOf("::1"), "6.6.6.6");
  assert.equal(ipOf("::ffff:127.0.0.1"), "6.6.6.6");
  app.set("trust proxy", parseTrustProxy("false"));
  assert.equal(ipOf("127.0.0.1"), "127.0.0.1");
});

test("login pela API: atrás do proxy local, cada cliente conta pelo seu IP (X-Forwarded-For)", async () => {
  const api = await startApi();
  try {
    const login = (ip: string, password: string) =>
      fetch(`${api.base}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ username: "garcom", password }),
      });
    for (let i = 0; i < 5; i++) assert.equal((await login("198.51.100.1", "errada")).status, 401);
    assert.equal((await login("198.51.100.1", PASSWORD)).status, 429);
    assert.equal((await login("198.51.100.2", PASSWORD)).status, 200);
  } finally {
    api.close();
  }
});

test("IP dos limites: IPv4 mapeado vira IPv4 e IPv6 é agrupado por /64", () => {
  assert.equal(ipKey("::ffff:10.0.0.1"), "10.0.0.1");
  assert.equal(ipKey("10.0.0.1"), "10.0.0.1");
  assert.equal(ipKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8:1:2:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:DB8:1::"), "2001:db8:1:0::/64");
  assert.equal(ipKey("::1"), "0:0:0:0::/64");
  assert.equal(ipKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(ipKey("lixo"), "desconhecido");
});

test("contadores em memória: teto de chaves (sai o mais antigo) e faxina no máximo 1x por minuto", () => {
  const m = new BoundedMap<number>(3);
  m.set("a", 1);
  m.set("b", 2);
  m.set("c", 3);
  m.set("a", 10); // atualizar leva "a" para o fim
  m.set("d", 4);
  assert.equal(m.size, 3);
  assert.equal(m.has("b"), false);
  assert.deepEqual([...m.entries()].map(([k]) => k), ["c", "a", "d"]);

  let calls = 0;
  const expired = () => (calls++, false);
  m.pruneEvery(PRUNE_INTERVAL_MS, expired);
  m.pruneEvery(PRUNE_INTERVAL_MS + 1000, expired); // menos de 1 min depois: não roda
  assert.equal(calls, 3);
  m.pruneEvery(2 * PRUNE_INTERVAL_MS, expired);
  assert.equal(calls, 6);

  let now = 0;
  const limiter = new RateLimiter({ limit: 1, windowMs: 60_000, now: () => now, maxKeys: 100 });
  for (let i = 0; i < 1000; i++) limiter.hit(`chave-${i}`);
  assert.equal(limiter.size, 100);
});

test("clientes: busca escapa curingas do LIKE, conta só letras/números e limita quem não é gestão", async () => {
  const api = await startApi();
  try {
    const c = api.services.customers;
    c.create({ name: "Ana Souza", phone: "11999990000" });
    c.create({ name: "Bruno 100% Lima" });
    for (let i = 0; i < 15; i++) c.create({ name: `Cliente Teste ${i}` });
    const inativo = c.create({ name: "Cliente Teste Inativo" });
    c.update(inativo.id, { active: false });

    const garcom = await api.as("garcom");
    for (const q of ["%%%", "___", "1 1", "a-b", "%%%a"]) {
      const r = await garcom.get(`/customers?q=${encodeURIComponent(q)}`);
      assert.equal(r.status, 400, q);
    }
    // Curingas viram texto: "%" só acha quem tem "%" no nome
    const gerente = await api.as("gerente");
    assert.deepEqual((await gerente.get(`/customers?q=${encodeURIComponent("%%%")}`)).body, []);
    assert.deepEqual((await gerente.get(`/customers?q=${encodeURIComponent("___")}`)).body, []);
    assert.deepEqual((await gerente.get(`/customers?q=${encodeURIComponent("1 1")}`)).body, []);
    assert.deepEqual(
      (await gerente.get(`/customers?q=${encodeURIComponent("100%")}`)).body.map((x: { name: string }) => x.name),
      ["Bruno 100% Lima"],
    );
    // Garçom: no máximo 10, só ativos (includeInactive ignorado)
    const many = await garcom.get("/customers?q=cliente&includeInactive=true");
    assert.equal(many.status, 200);
    assert.equal(many.body.length, 10);
    assert.ok(many.body.every((x: { name: string }) => x.name !== "Cliente Teste Inativo"));
    assert.deepEqual(Object.keys(many.body[0]).sort(), ["address", "addressNotes", "id", "name", "notes", "phone"]);
    // Gestão vê todos, e os inativos quando pede
    assert.equal((await gerente.get("/customers?q=cliente&includeInactive=true")).body.length, 16);
    // Telefone: só com 8+ dígitos
    assert.deepEqual((await garcom.get("/customers?q=99999")).body, []);
    assert.deepEqual((await garcom.get("/customers?q=99999000")).body.map((x: { name: string }) => x.name), ["Ana Souza"]);
  } finally {
    api.close();
  }
});

test("quem não é gestão: só pedidos ativos ou de hoje em GET /orders e /orders/:id; cozinha sem customerId", async () => {
  const api = await startApi();
  try {
    const p = api.services.products.create({ name: "Pizza", category: "pizzas", priceCents: 5000 });
    const cli = api.services.customers.create({ name: "Cliente Teste", phone: "11900000000", address: "Rua X, 1" });
    const o = api.services.orders;
    const ativo = o.create({ type: "delivery", customerId: cli.id, items: [{ productId: p.id }], send: true });
    const hoje = o.create({ type: "balcao", items: [{ productId: p.id }] });
    o.cancel(hoje.id, { reason: "teste" });
    const antigo = o.create({ type: "balcao", items: [{ productId: p.id }] });
    o.cancel(antigo.id, { reason: "teste" });
    const db = (o as unknown as { db: ReturnType<typeof openDatabase> }).db;
    const tresDias = new Date(Date.now() - 3 * 86400_000).toISOString();
    db.prepare("UPDATE orders SET created_at = ?, closed_at = ? WHERE id = ?").run(tresDias, tresDias, antigo.id);

    const cozinha = await api.as("cozinha");
    const ids = async (q: string) => (await cozinha.get(`/orders${q}`)).body.map((x: { id: number }) => x.id).sort();
    assert.deepEqual(await ids(""), [ativo.id, hoje.id].sort());
    assert.deepEqual(await ids("?status=cancelado"), [hoje.id]);
    assert.deepEqual(await ids("?status=ativos"), [ativo.id]);
    const seen = (await cozinha.get(`/orders/${ativo.id}`)).body;
    assert.equal(seen.customerId, null);
    assert.equal(seen.customerName, "Cliente Teste");
    assert.equal((await cozinha.get(`/orders/${antigo.id}`)).status, 404);
    // Garçom e caixa: mesmo corte (ativos ou de hoje), mas com os dados de contato
    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      assert.deepEqual((await u.get("/orders")).body.map((x: { id: number }) => x.id).sort(), [ativo.id, hoje.id].sort());
      assert.deepEqual((await u.get("/orders?status=cancelado")).body.map((x: { id: number }) => x.id), [hoje.id]);
      assert.equal((await u.get(`/orders/${antigo.id}`)).status, 404, role);
      assert.equal((await u.get(`/orders/${hoje.id}`)).status, 200, role);
      assert.equal((await u.get(`/orders/${ativo.id}`)).body.customerId, cli.id);
    }
    // Ações por id também respeitam o corte: trocar o id na URL não alcança pedido antigo
    for (const role of ["garcom", "caixa", "cozinha"] as const) {
      const u = await api.as(role);
      assert.equal((await u.post(`/orders/${antigo.id}/advance`, {})).status, 404, role);
      assert.equal((await u.post(`/orders/${antigo.id}/items/1/advance`, {})).status, 404, role);
      assert.equal((await u.get(`/orders/${antigo.id}/tickets`)).status, 404, role);
    }
    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      assert.equal((await u.post(`/orders/${antigo.id}/deliver`, {})).status, 404, role);
      assert.equal((await u.post(`/orders/${antigo.id}/send`, {})).status, 404, role);
    }
    // Pedido criado ontem e fechado hoje (balcão que virou a meia-noite) continua visível
    db.prepare("UPDATE orders SET created_at = ?, closed_at = ? WHERE id = ?").run(
      new Date(Date.now() - 2 * 86400_000).toISOString(),
      new Date().toISOString(),
      hoje.id,
    );
    assert.equal((await (await api.as("caixa")).get(`/orders/${hoje.id}`)).status, 200);
    // Gestão vê o histórico inteiro
    const gerente = await api.as("gerente");
    assert.equal((await gerente.get("/orders")).body.length, 3);
    assert.equal((await gerente.get(`/orders/${antigo.id}`)).status, 200);
  } finally {
    api.close();
  }
});

test("pedidos: conta de mesa aberta traz todos os pedidos dela, mesmo os de outro dia", async () => {
  const api = await startApi();
  try {
    const p = api.services.products.create({ name: "Pizza", category: "pizzas", priceCents: 5000 });
    const mesa = api.services.tables.create({ number: 1, seats: 4 });
    const o = api.services.orders;
    const primeiro = o.create({ type: "mesa", tableId: mesa.id, items: [{ productId: p.id }] });
    const segundo = o.create({ type: "mesa", tableId: mesa.id, items: [{ productId: p.id }] });
    o.cancel(primeiro.id, { reason: "teste" });
    const db = (o as unknown as { db: ReturnType<typeof openDatabase> }).db;
    const doisDias = new Date(Date.now() - 2 * 86400_000).toISOString();
    db.prepare("UPDATE orders SET created_at = ?, closed_at = ? WHERE id = ?").run(doisDias, doisDias, primeiro.id);
    const billId = segundo.billId!;

    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      const ids = (await u.get(`/orders?billId=${billId}`)).body.map((x: { id: number }) => x.id).sort();
      assert.deepEqual(ids, [primeiro.id, segundo.id].sort(), role);
      assert.equal((await u.get(`/orders/${primeiro.id}`)).status, 200, role);
      // Sem o filtro da conta, o cancelado de outro dia não aparece
      assert.ok(!(await u.get("/orders")).body.some((x: { id: number }) => x.id === primeiro.id));
    }
  } finally {
    api.close();
  }
});

test("clientes: garçom e caixa recebem só o contato de clientes ativos; gestão vê tudo", async () => {
  const api = await startApi();
  try {
    const c = api.services.customers;
    const ana = c.create({
      name: "Ana Teste",
      phone: "11999990000",
      email: "ana@exemplo.test",
      address: "Rua Fictícia, 1",
      addressNotes: "casa 2",
      birthDate: "1990-01-01",
      notes: "prefere sem cebola",
    });
    const inativo = c.create({ name: "Bia Inativa", phone: "11988887777" });
    c.update(inativo.id, { active: false });
    const contact = ["address", "addressNotes", "id", "name", "notes", "phone"];

    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      const seen = await u.get(`/customers/${ana.id}`);
      assert.equal(seen.status, 200);
      assert.deepEqual(Object.keys(seen.body).sort(), contact, role);
      assert.equal(seen.body.address, "Rua Fictícia, 1");
      // Inativo: 404 no cadastro, na fidelidade e ao editar
      assert.equal((await u.get(`/customers/${inativo.id}`)).status, 404, role);
      assert.equal((await u.get(`/loyalty/customers/${inativo.id}`)).status, 404, role);
      assert.equal((await u.get(`/loyalty/customers/${inativo.id}/rewards`)).status, 404, role);
      assert.equal((await u.patch(`/customers/${inativo.id}`, { name: "Outro" })).status, 404, role);
      assert.equal((await u.get(`/loyalty/customers/${ana.id}`)).status, 200, role);
      // Criar e editar devolvem só o contato
      const created = await u.post("/customers", { name: `Novo ${role}`, notes: "mesa perto da janela" });
      assert.equal(created.status, 201);
      assert.deepEqual(Object.keys(created.body).sort(), contact);
      assert.equal(created.body.notes, "mesa perto da janela");
      const createdLog = api.services.audit.list({ action: "cliente.cadastrar" }).items.find((e) => e.entityId === created.body.id)!;
      assert.equal(createdLog.username, role);
      assert.deepEqual(createdLog.details!.fields, ["nome", "observações"]);
      assert.ok(!JSON.stringify(createdLog.details).includes("janela"), "valor não vai para a trilha");
      const edited = await u.patch(`/customers/${ana.id}`, { addressNotes: "casa 3", notes: `gosta de mesa perto da janela (${role})` });
      assert.deepEqual(Object.keys(edited.body).sort(), contact);
      assert.equal(edited.body.notes, `gosta de mesa perto da janela (${role})`);
      // E-mail, aniversário e ativar/desativar: só a gestão (403, nada muda)
      assert.equal((await u.post("/customers", { name: "Com email", email: `${role}@exemplo.test` })).status, 403, role);
      assert.equal((await u.post("/customers", { name: "Com aniversário", birthDate: "1990-05-05" })).status, 403, role);
      assert.equal((await u.patch(`/customers/${ana.id}`, { email: "outro@exemplo.test" })).status, 403, role);
      assert.equal((await u.patch(`/customers/${ana.id}`, { birthDate: null })).status, 403, role);
      assert.equal((await u.patch(`/customers/${ana.id}`, { active: false })).status, 403, role);
      // Consentimento (fidelidade e marketing) só a gestão marca, inclusive no cadastro
      assert.equal((await u.post("/customers", { name: "Com fidelidade", loyaltyConsent: true })).status, 403, role);
      assert.equal((await u.post("/customers", { name: "Com marketing", marketingConsent: true })).status, 403, role);
      assert.equal((await u.post("/customers", { name: `Sem marcar ${role}`, loyaltyConsent: false, marketingConsent: false })).status, 201, role);
      // O 403 vem antes de gravar: nenhum cliente "Com ..." e nenhum consentimento na trilha
      assert.equal(api.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name LIKE 'Com %'").get()!.n, 0);
      assert.equal(api.services.audit.list({ action: "consentimento.fidelidade" }).total, 0);
      // Trilha: quem editou e quais campos (sem os valores)
      const log = api.services.audit.list({ action: "cliente.editar" }).items.find((e) => e.username === role && e.entityId === ana.id)!;
      assert.equal(log.username, role);
      assert.equal(log.entityId, ana.id);
      assert.ok((log.details!.fields as string[]).includes("observações"));
      assert.ok(!JSON.stringify(log.details).includes("janela"), "valor não vai para a trilha");
    }
    assert.throws(() => c.history(ana.id, { id: 1, name: "x", username: "x", role: "caixa" }), /só dono ou gerente/);

    const gerente = await api.as("gerente");
    const full = (await gerente.get(`/customers/${ana.id}`)).body;
    assert.equal(full.email, "ana@exemplo.test");
    assert.equal(full.birthDate, "1990-01-01");
    assert.equal(full.notes, "gosta de mesa perto da janela (caixa)"); // editada pelo salão
    assert.equal(full.history.purchases, 0);
    assert.equal((await gerente.get(`/customers/${inativo.id}`)).body.active, false);
    assert.equal((await gerente.get(`/loyalty/customers/${inativo.id}`)).status, 200);
    // Busca: no máximo 80 caracteres
    assert.equal((await gerente.get(`/customers?q=${"a".repeat(81)}`)).status, 400);
    assert.equal((await gerente.get(`/customers?q=${"a".repeat(80)}`)).status, 200);
  } finally {
    api.close();
  }
});

test("limitador em memória: bloqueio ativo nunca sai do mapa lotado; só bloqueios = recusa", () => {
  // BoundedMap: vencidas saem primeiro, depois as sem bloqueio (mais antigas); bloqueio fica
  const m = new BoundedMap<{ locked: boolean; dead: boolean }>(3, {
    expired: (v) => v.dead,
    locked: (v) => v.locked,
  });
  m.set("trava", { locked: true, dead: false });
  m.set("livre", { locked: false, dead: false });
  m.set("velha", { locked: false, dead: true });
  assert.equal(m.set("nova1", { locked: false, dead: false }), true);
  assert.deepEqual([...m.entries()].map(([k]) => k), ["trava", "livre", "nova1"]); // a vencida saiu
  assert.equal(m.set("nova2", { locked: true, dead: false }), true);
  assert.deepEqual([...m.entries()].map(([k]) => k), ["trava", "nova1", "nova2"]); // a mais antiga sem bloqueio
  m.set("nova1", { locked: true, dead: false });
  assert.equal(m.set("nova3", { locked: false, dead: false }), false); // só bloqueios: não entra
  assert.equal(m.has("trava"), true);

  // Limitador público: trava um IP e lota o mapa com milhares de chaves
  let now = 0;
  const limiter = new RateLimiter({ limit: 2, windowMs: 60_000, now: () => now, maxKeys: 100 });
  for (let i = 0; i < 3; i++) limiter.hit("atacante");
  for (let i = 0; i < 5000; i++) limiter.hit(`chave-${i}`);
  assert.equal(limiter.size, 100);
  assert.ok(limiter.peek("atacante") > 0);
  assert.ok(limiter.hit("atacante") > 0);
  // Mapa só com bloqueios: a chave nova é recusada (espera de uma janela)
  for (let i = 0; i < 200; i++) for (let j = 0; j < 2; j++) limiter.hit(`bloq-${i}`);
  assert.equal(limiter.hit("chegou-agora"), 60);
  assert.ok(limiter.peek("atacante") > 0);
  // Passada a janela, tudo venceu e volta a caber
  now += 60_000;
  assert.equal(limiter.hit("chegou-agora"), 0);
});

test("rotas públicas: 404 de produto inexistente com código válido não conta como código inválido", async () => {
  const api = await startApi();
  try {
    for (let n = 1; n <= 4; n++) api.services.tables.create({ number: n, seats: 4 });
    const codes = api.services.tables.listQrCodes().map((t) => t.qrToken);
    // 4 mesas x 9 pedidos (abaixo do limite de pedidos por código) = 36 respostas 404
    let notFound = 0;
    for (const qr of codes) {
      for (let i = 0; i < 9; i++) {
        const r = await api.call("POST", `/public/tables/${qr}/orders`, { items: [{ productId: 99999, quantity: 1 }] });
        assert.equal(r.status, 404);
        notFound++;
      }
    }
    assert.ok(notFound > PUBLIC_INVALID_CODE_LIMIT.limit);
    // Não virou 429: o mesmo IP continua usando a mesa
    assert.equal((await api.call("GET", `/public/tables/${codes[0]}`)).status, 200);
    // Já o código inválido continua contando
    for (let i = 0; i < PUBLIC_INVALID_CODE_LIMIT.limit; i++) {
      assert.equal((await api.call("GET", `/public/tables/chute-${i}-xxxx`)).status, 404);
    }
    assert.equal((await api.call("GET", `/public/tables/${codes[0]}`)).status, 429);
  } finally {
    api.close();
  }
});

test("limites de entrada nos pedidos e no cadastro de clientes", () => {
  const { s, lasanha, mesa1 } = setup();
  assert.throws(() => s.orders.create({ type: "balcao", items: [{ productId: lasanha.id, quantity: 100 }] }), /No máximo 99/);
  assert.ok(s.orders.create({ type: "balcao", items: [{ productId: lasanha.id, quantity: 99 }] }));
  const long = (n: number) => "x".repeat(n);
  assert.throws(() => s.orders.create({ type: "balcao", customerName: long(81) }));
  assert.throws(() => s.orders.create({ type: "balcao", notes: long(301) }));
  assert.throws(() => s.orders.create({ type: "balcao", items: [{ productId: lasanha.id, notes: long(201) }] }));
  assert.throws(() =>
    s.orders.create({ type: "delivery", customerPhone: long(21), deliveryAddress: "Rua A, 1", items: [] }),
  );
  assert.throws(() => s.orders.create({ type: "delivery", customerPhone: "11900000000", deliveryAddress: long(304) }));
  // Endereço do cadastro (200) + complemento (100), como a tela junta, cabe
  assert.ok(s.orders.create({ type: "delivery", customerPhone: "11900000000", deliveryAddress: `${long(200)} - ${long(100)}` }));
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.cancel(o.id, { reason: long(201) }));

  assert.throws(() => s.customers.create({ name: long(81) }));
  assert.throws(() => s.customers.create({ name: "Cliente", phone: "1".repeat(21) }));
  assert.throws(() => s.customers.create({ name: "Cliente", address: long(201) }));
  assert.throws(() => s.customers.create({ name: "Cliente", notes: long(301) }));
  const c = s.customers.create({ name: "Cliente", address: long(200), addressNotes: long(100), notes: long(300) });
  assert.throws(() => s.customers.update(c.id, { notes: long(301) }));

  // Conta da mesa: nome e observação também têm limite
  s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const bill = s.bills.list({ status: "aberta" })[0]!;
  assert.throws(() => s.bills.update(bill.id, { customerName: long(81) }));
});

test("desconto não pode passar do subtotal + taxas (pedido e conta da mesa)", () => {
  const { s, lasanha, mesa1 } = setup();
  // Delivery: 50,00 + entrega 8,00
  const d = s.orders.create({
    type: "delivery",
    customerPhone: "11900000000",
    deliveryAddress: "Rua A, 1",
    deliveryFeeCents: 800,
    items: [{ productId: lasanha.id }],
  });
  assert.throws(() => s.orders.update(d.id, { discountCents: 5801 }), /Desconto maior que o valor do pedido/);
  assert.equal(s.orders.update(d.id, { discountCents: 5800 }).totals.totalCents, 0);
  // Tirar a taxa de entrega com o desconto cheio deixaria o total negativo
  assert.throws(() => s.orders.update(d.id, { deliveryFeeCents: 0 }), /Desconto maior/);

  // Mesa: 50,00 + 10% = 55,00
  const m = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  deliver(s, m.id);
  const billId = m.billId!;
  s.bills.update(billId, { serviceFeePercent: 10 });
  assert.throws(() => s.bills.update(billId, { discountCents: 5501 }), /Desconto maior que o valor da conta/);
  assert.equal(s.bills.get(billId).totals.discountCents, 0); // nada foi gravado
  assert.equal(s.bills.update(billId, { discountCents: 5500 }).totals.totalCents, 0);
});

test("contas de mesa: garçom e caixa só veem contas abertas ou abertas hoje; gestão vê todas", async () => {
  const api = await startApi();
  try {
    const p = api.services.products.create({ name: "Pizza", category: "pizzas", priceCents: 5000 });
    const mesa1 = api.services.tables.create({ number: 1, seats: 4 });
    const mesa2 = api.services.tables.create({ number: 2, seats: 4 });
    const mesa3 = api.services.tables.create({ number: 3, seats: 4 });
    const { orders, bills } = api.services;
    const pay = (billId: number) => {
      const total = bills.get(billId).totals.totalCents;
      bills.close(billId, { payments: [{ method: "pix", amountCents: total }] });
    };
    // Conta paga de outro dia
    const velho = orders.create({ type: "mesa", tableId: mesa1.id, customerName: "Cliente Antigo", items: [{ productId: p.id }] });
    deliver(api.services, velho.id);
    pay(velho.billId!);
    const db = (orders as unknown as { db: ReturnType<typeof openDatabase> }).db;
    const old = new Date(Date.now() - 3 * 86400_000).toISOString();
    db.prepare("UPDATE table_bills SET opened_at = ?, closed_at = ? WHERE id = ?").run(old, old, velho.billId);
    db.prepare("UPDATE orders SET created_at = ? WHERE id = ?").run(old, velho.id);
    // Conta paga hoje e conta aberta (começou "ontem")
    const hoje = orders.create({ type: "mesa", tableId: mesa2.id, items: [{ productId: p.id }] });
    deliver(api.services, hoje.id);
    pay(hoje.billId!);
    const aberta = orders.create({ type: "mesa", tableId: mesa3.id, items: [{ productId: p.id }] });
    db.prepare("UPDATE table_bills SET opened_at = ? WHERE id = ?").run(old, aberta.billId);
    // A conta paga hoje foi aberta ontem (virou a meia-noite): continua visível para reimprimir
    db.prepare("UPDATE table_bills SET opened_at = ? WHERE id = ?").run(old, hoje.billId);

    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      const ids = (await u.get("/bills")).body.map((b: { id: number }) => b.id).sort();
      assert.deepEqual(ids, [hoje.billId, aberta.billId].sort(), role);
      assert.deepEqual((await u.get("/bills?status=paga")).body.map((b: { id: number }) => b.id), [hoje.billId], role);
      assert.equal((await u.get(`/bills/${velho.billId}`)).status, 404, role);
      assert.equal((await u.get(`/bills/${velho.billId}/receipt`)).status, 404, role);
      assert.equal((await u.get(`/bills/${velho.billId}/split?people=2`)).status, 404, role);
      assert.equal((await u.get(`/bills/${hoje.billId}`)).status, 200, role);
      const open = (await u.get(`/bills/${aberta.billId}`)).body;
      assert.deepEqual(open.orders.map((o: { id: number }) => o.id), [aberta.id], role);
      assert.equal((await u.get(`/bills/${aberta.billId}/receipt`)).status, 200, role);
    }
    // Gestão continua vendo tudo
    const gerente = await api.as("gerente");
    assert.equal((await gerente.get("/bills")).body.length, 3);
    const seen = await gerente.get(`/bills/${velho.billId}`);
    assert.equal(seen.status, 200);
    assert.equal(seen.body.orders.length, 1);
    assert.equal(seen.body.orders[0].customerName, "Cliente Antigo");
    assert.equal((await gerente.get(`/bills/${velho.billId}/receipt`)).status, 200);
  } finally {
    api.close();
  }
});

test("clientes: telefone repetido não revela de quem é para garçom/caixa; gestão vê", async () => {
  const api = await startApi();
  try {
    const ana = api.services.customers.create({ name: "Ana Teste", phone: "11999990000" });
    const outro = api.services.customers.create({ name: "Outro Teste" });
    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      const created = await u.post("/customers", { name: "Novo", phone: "(11) 99999-0000" });
      assert.equal(created.status, 409, role);
      assert.equal(created.body.error, "Telefone já cadastrado", role);
      const edited = await u.patch(`/customers/${outro.id}`, { phone: "11999990000" });
      assert.equal(edited.status, 409, role);
      assert.equal(edited.body.error, "Telefone já cadastrado", role);
    }
    const gerente = await api.as("gerente");
    const res = await gerente.post("/customers", { name: "Novo", phone: "11999990000" });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, `Telefone já cadastrado para "Ana Teste" (cliente ${ana.id})`);
  } finally {
    api.close();
  }
});

test("pedidos: garçom e caixa não ligam pedido a cliente inativo (404); gestão liga", async () => {
  const api = await startApi();
  try {
    const p = api.services.products.create({ name: "Pizza", category: "pizzas", priceCents: 5000 });
    const c = api.services.customers;
    const inativo = c.create({ name: "Bia Inativa", phone: "11988887777", address: "Rua Fictícia, 2" });
    c.update(inativo.id, { active: false });
    const ativo = c.create({ name: "Caio Ativo", phone: "11977776666" });
    for (const role of ["garcom", "caixa"] as const) {
      const u = await api.as(role);
      const created = await u.post("/orders", { type: "balcao", customerId: inativo.id, items: [{ productId: p.id }] });
      assert.equal(created.status, 404, role);
      const order = await u.post("/orders", { type: "balcao", customerId: ativo.id, items: [{ productId: p.id }] });
      assert.equal(order.status, 201, role);
      assert.equal(order.body.customerName, "Caio Ativo");
      assert.equal((await u.patch(`/orders/${order.body.id}`, { customerId: inativo.id })).status, 404, role);
    }
    const gerente = await api.as("gerente");
    const ok = await gerente.post("/orders", { type: "balcao", customerId: inativo.id, items: [{ productId: p.id }] });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.customerName, "Bia Inativa");
  } finally {
    api.close();
  }
});

test("contas de mesa: garçom e caixa não ligam conta nem comanda a cliente inativo (404)", async () => {
  const api = await startApi();
  try {
    const c = api.services.customers;
    const inativo = c.create({ name: "Bia Inativa", phone: "11988887777" });
    c.update(inativo.id, { active: false });
    const roles = ["garcom", "caixa"] as const;
    for (const [i, role] of roles.entries()) {
      const mesa = api.services.tables.create({ number: 10 + i, seats: 4 });
      const u = await api.as(role);
      assert.equal((await u.post(`/tables/${mesa.id}/open`, { customerId: inativo.id })).status, 404, role);
      const bill = await u.post(`/tables/${mesa.id}/open`, {});
      assert.equal(bill.status, 201, role);
      assert.equal((await u.patch(`/bills/${bill.body.id}`, { customerId: inativo.id })).status, 404, role);
      assert.equal((await u.post(`/bills/${bill.body.id}/tabs`, { label: "Bia", customerId: inativo.id })).status, 404, role);
      assert.equal(api.services.bills.get(bill.body.id).customerName, null, role);
    }
    const mesa = api.services.tables.create({ number: 20, seats: 4 });
    const gerente = await api.as("gerente");
    const ok = await gerente.post(`/tables/${mesa.id}/open`, { customerId: inativo.id });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.customerName, "Bia Inativa");
  } finally {
    api.close();
  }
});

test("clientes: garçom/caixa fazem até 60 buscas por minuto (depois 429); gestão sem limite", async () => {
  const db = openDatabase(":memory:");
  let now = Date.parse("2026-12-22T12:00:00Z");
  const customers = new CustomersService(db, { now: () => now });
  customers.create({ name: "Ana Teste" });
  const garcom = { id: 10, name: "g", username: "g", role: "garcom" as const };
  const caixa = { id: 11, name: "c", username: "c", role: "caixa" as const };
  const gerente = { id: 12, name: "m", username: "m", role: "gerente" as const };
  for (let i = 0; i < STAFF_SEARCHES_PER_MINUTE; i++) customers.list({ q: "ana" }, garcom);
  assert.throws(() => customers.list({ q: "ana" }, garcom), (err: unknown) => {
    tooMany(err);
    assert.match((err as Error).message, /Muitas buscas de clientes/);
    return true;
  });
  // A busca curta (recusada com 400) também conta: não serve para escapar do limite
  assert.throws(() => customers.list({ q: "a" }, garcom), tooMany);
  // O limite é por usuário: o caixa ainda busca
  assert.equal(customers.list({ q: "ana" }, caixa).length, 1);
  for (let i = 0; i < 200; i++) customers.list({ q: "ana" }, gerente);
  now += 60_000;
  assert.equal(customers.list({ q: "ana" }, garcom).length, 1);

  // Pela API: 429 com Retry-After
  const api = await startApi();
  try {
    const u = await api.as("garcom");
    for (let i = 0; i < STAFF_SEARCHES_PER_MINUTE; i++) assert.equal((await u.get("/customers?q=ana")).status, 200);
    const blocked = await u.get("/customers?q=ana");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  } finally {
    api.close();
  }
});

test("login: lotar o mapa com nomes inventados não apaga a contagem de um usuário que existe", () => {
  const db = openDatabase(":memory:");
  const now = Date.parse("2026-12-22T12:00:00Z");
  const users = new UsersService(db, { now: () => now, maxKeys: 20 });
  users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  // 9 falhas do dono, de IPs variados (falta 1 para bloquear o usuário)
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_USER - 1; i++) {
    assert.throws(() => users.login({ username: "dono", password: "chute" }, `203.0.113.${i}`), /inválidos/);
  }
  // Atacante lota o mapa geral com nomes que não existem
  for (let i = 0; i < 60; i++) {
    assert.throws(() => users.login({ username: `robo${i}`, password: "x" }, `198.51.100.${i}`));
  }
  const internals = users as unknown as {
    loginFailures: BoundedMap<unknown>;
    userFailures: Map<string, { count: number }>;
  };
  assert.ok(internals.loginFailures.size <= 20);
  assert.equal(internals.loginFailures.has("u:dono"), false);
  assert.equal(internals.userFailures.get("u:dono")?.count, LOGIN_MAX_FAILURES_PER_USER - 1);
  assert.equal(internals.userFailures.has("u:robo1"), false);
  // A 10ª falha bloqueia o dono para quem não tem aparelho conhecido
  assert.throws(() => users.login({ username: "dono", password: "chute" }, "203.0.113.200"), /inválidos/);
  assert.throws(() => users.login({ username: "dono", password: PASSWORD }, "10.0.0.50"), tooMany);
});
