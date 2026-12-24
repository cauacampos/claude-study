import { test } from "node:test";
import assert from "node:assert/strict";
import { PASSWORD, startApi } from "./http-helpers.js";
import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/services.js";

test("sem login a API recusa; /health e /auth/login são públicos", async () => {
  const api = await startApi();
  try {
    assert.equal((await api.call("GET", "/health")).status, 200);
    assert.equal((await api.call("GET", "/tables")).status, 401);
    assert.equal((await api.call("GET", "/tables", undefined, "token-falso")).status, 401);

    const wrong = await api.call("POST", "/auth/login", { username: "dono", password: "errada" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, "Usuário ou senha inválidos");

    const ok = await api.call("POST", "/auth/login", { username: "DONO", password: PASSWORD });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, "dono");
    assert.equal(ok.body.user.password_hash, undefined); // senha nunca é devolvida
    assert.equal((await api.call("GET", "/auth/me", undefined, ok.body.token)).body.username, "dono");

    // Logout invalida o token
    await api.call("POST", "/auth/logout", undefined, ok.body.token);
    assert.equal((await api.call("GET", "/auth/me", undefined, ok.body.token)).status, 401);

    // Setup só funciona uma vez
    assert.deepEqual((await api.call("GET", "/auth/setup")).body, { available: false });
    assert.equal((await api.call("POST", "/auth/setup", { name: "X", username: "xx1", password: "123456", role: "dono" })).status, 409);
  } finally {
    api.close();
  }
});

test("permissões por perfil", async () => {
  const api = await startApi();
  try {
    const dono = await api.as("dono");
    const garcom = await api.as("garcom");
    const cozinha = await api.as("cozinha");
    const caixa = await api.as("caixa");

    // Cadastros: só dono/gerente
    assert.equal((await garcom.post("/tables", { number: 1, seats: 4 })).status, 403);
    assert.equal((await dono.post("/tables", { number: 1, seats: 4 })).status, 201);
    const product = await dono.post("/products", { name: "Lasanha", category: "massas", priceCents: 5000 });

    // Garçom lança pedido e o pedido registra quem lançou
    const order = await garcom.post("/orders", { type: "balcao", items: [{ productId: product.body.id }] });
    assert.equal(order.status, 201);
    assert.equal(order.body.createdBy, (await garcom.get("/auth/me")).body.id);

    // Cozinha não lança pedido, mas avança o preparo
    assert.equal((await cozinha.post("/orders", { type: "balcao" })).status, 403);
    assert.equal((await cozinha.post(`/orders/${order.body.id}/advance`)).status, 200);

    // Garçom não recebe pagamento; caixa recebe, mas não dá desconto
    const pay = { payments: [{ method: "pix", amountCents: 5000 }] };
    assert.equal((await garcom.post(`/orders/${order.body.id}/close`, pay)).status, 403);
    const discount = await caixa.post(`/orders/${order.body.id}/close`, { discountCents: 100, payments: [{ method: "pix", amountCents: 4900 }] });
    assert.equal(discount.status, 403);
    assert.equal((await caixa.post(`/orders/${order.body.id}/close`, pay)).status, 200);

    // Financeiro, relatórios e usuários: só dono/gerente
    assert.equal((await caixa.get("/payables")).status, 403);
    assert.equal((await caixa.get("/reports/summary")).status, 403);
    assert.equal((await caixa.get("/reports/period?all=true")).status, 403);
    assert.equal((await garcom.get("/users")).status, 403);
    assert.equal((await dono.get("/users")).body.length, 5);
  } finally {
    api.close();
  }
});

test("gerente não cria dono; usuário desativado perde o acesso", () => {
  const s = createServices(openDatabase(":memory:"));
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const gerente = s.users.create({ name: "G", username: "ger", password: PASSWORD, role: "gerente" }, dono);
  assert.throws(() => s.users.create({ name: "D2", username: "dono2", password: PASSWORD, role: "dono" }, gerente), /Só o dono/);

  const garcom = s.users.create({ name: "Ana", username: "ana", password: PASSWORD, role: "garcom" }, gerente);
  const { token } = s.users.login({ username: "ana", password: PASSWORD });
  assert.equal(s.users.authenticate(token).id, garcom.id);
  s.users.update(garcom.id, { active: false }, gerente);
  assert.throws(() => s.users.authenticate(token), /Login inválido/);
  assert.throws(() => s.users.login({ username: "ana", password: PASSWORD }), /desativado/);
  // Conta de gerente (inclusive a própria) só o dono altera; o dono não se desativa.
  assert.throws(() => s.users.update(gerente.id, { active: false }, gerente), /Só o dono/);
  assert.throws(() => s.users.update(dono.id, { active: false }, dono), /próprio usuário/);
});

test("primeiro acesso: GET /auth/setup diz se dá para criar o dono", async () => {
  const { createApp } = await import("../src/app.js");
  const { app } = createApp(openDatabase(":memory:"));
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as import("node:net").AddressInfo).port}`;
  try {
    assert.deepEqual(await (await fetch(`${base}/auth/setup`)).json(), { available: true });
    const res = await fetch(`${base}/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Maria", username: "maria", password: "123456" }),
    });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).role, "dono");
    assert.deepEqual(await (await fetch(`${base}/auth/setup`)).json(), { available: false });
  } finally {
    server.close();
  }
});
