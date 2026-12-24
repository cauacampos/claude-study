import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { PASSWORD, startApi } from "./http-helpers.js";
import { deliver, setup } from "./helpers.js";
import { openDatabase } from "../src/db/connection.js";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { UsersService } from "../src/modules/users/users.service.js";
import { AuditService, maskIp } from "../src/modules/audit/audit.service.js";
import { CUSTOMER_RETENTION_DAYS, PrivacyService } from "../src/modules/privacy/privacy.service.js";
import { LOGIN_MAX_FAILURES_PER_IP } from "../src/modules/users/users.service.js";

const DAY = 24 * 3600_000;

/** Dono, gerente e caixa num banco em memória. */
function staff() {
  const s = createServices(openDatabase(":memory:"));
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const gerente = s.users.create({ name: "Gerente", username: "gerente", password: PASSWORD, role: "gerente" }, dono);
  const caixa = s.users.create({ name: "Caixa", username: "caixa", password: PASSWORD, role: "caixa" }, dono);
  return { s, dono, gerente, caixa };
}

const forbidden = /Só o dono cria ou altera contas de dono e gerente/;

// ---------------------------------------------------------------------------
// 1. Gerente x gerente
// ---------------------------------------------------------------------------

test("contas de gerente: só o dono cria, edita, troca a senha, desativa ou desbloqueia", () => {
  const { s, dono, gerente, caixa } = staff();
  const outro = s.users.create({ name: "G2", username: "ger2", password: PASSWORD, role: "gerente" }, dono);
  // Gerente não mexe em outro gerente (nem em si mesmo pelo cadastro)
  assert.throws(() => s.users.create({ name: "G3", username: "ger3", password: PASSWORD, role: "gerente" }, gerente), forbidden);
  assert.throws(() => s.users.update(outro.id, { name: "Novo" }, gerente), forbidden);
  assert.throws(() => s.users.update(outro.id, { password: "outra123" }, gerente), forbidden);
  assert.throws(() => s.users.update(outro.id, { active: false }, gerente), forbidden);
  assert.throws(() => s.users.update(gerente.id, { name: "Eu" }, gerente), forbidden);
  assert.throws(() => s.users.unlock(outro.id, gerente), forbidden);
  // Nem promove alguém a gerente
  assert.throws(() => s.users.update(caixa.id, { role: "gerente" }, gerente), forbidden);
  // Caixa, garçom e cozinha continuam com o gerente
  s.users.update(caixa.id, { role: "garcom", password: "nova123" }, gerente);
  s.users.unlock(caixa.id, gerente);
  assert.equal(s.users.create({ name: "K", username: "coz1", password: PASSWORD, role: "cozinha" }, gerente).role, "cozinha");
  // O dono faz tudo
  s.users.update(outro.id, { name: "Gerente 2", active: false }, dono);
  s.users.unlock(outro.id, dono);
  assert.equal(s.users.create({ name: "G4", username: "ger4", password: PASSWORD, role: "gerente" }, dono).role, "gerente");
});

test("contas de gerente pela API: 403 para o gerente, 200 para o dono", async () => {
  const api = await startApi();
  try {
    const gerente = await api.as("gerente");
    const dono = await api.as("dono");
    const id = api.services.users.list().find((u) => u.username === "gerente")!.id;
    const caixaId = api.services.users.list().find((u) => u.username === "caixa")!.id;
    assert.equal((await gerente.patch(`/users/${id}`, { name: "X" })).status, 403);
    assert.equal((await gerente.post(`/users/${id}/unlock`)).status, 403);
    assert.equal((await gerente.post("/users", { name: "G", username: "gerente2", password: PASSWORD, role: "gerente" })).status, 403);
    assert.equal((await gerente.patch(`/users/${caixaId}`, { name: "Caixa 1" })).status, 200);
    assert.equal((await dono.patch(`/users/${id}`, { name: "Gerente" })).status, 200);
  } finally {
    api.close();
  }
});

test("rede liberada pelo gerente não tira o bloqueio usuário + IP de outro gerente; a trilha guarda o IP mascarado", () => {
  const db = openDatabase(":memory:");
  const users = new UsersService(db);
  const dono = users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const gerente = users.create({ name: "G", username: "gerente", password: PASSWORD, role: "gerente" }, dono);
  users.create({ name: "G2", username: "ger2", password: PASSWORD, role: "gerente" }, dono);
  const ip = "198.51.100.23";
  for (let i = 0; i < 5; i++) assert.throws(() => users.login({ username: "ger2", password: "x" }, ip));
  for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IP; i++) assert.throws(() => users.login({ username: `x${i}`, password: "x" }, ip));
  users.unblockNetwork({ ip }, gerente);
  assert.throws(() => users.login({ username: "ger2", password: PASSWORD }, ip), /Muitas tentativas/);
  const entry = new AuditService(db).list({ action: "rede.liberar" }).items[0]!;
  assert.deepEqual(entry.details, { network: "198.51.100.x" });
  assert.equal(entry.userName, "G");
  assert.equal(maskIp("2001:db8:1:2::/64"), "2001:db8:1:2::/64");
});

// ---------------------------------------------------------------------------
// 2. Trilha de auditoria
// ---------------------------------------------------------------------------

test("trilha: usuários, cancelamentos, descontos e caixa ficam registrados (sem dado pessoal)", () => {
  const { s, lasanha, mesa1 } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const caixa = s.users.create({ name: "Caixa", username: "caixa", password: PASSWORD, role: "caixa" }, dono);
  s.users.update(caixa.id, { role: "garcom", active: false, password: "nova123", name: "Caixa 2" }, dono);
  s.users.update(caixa.id, { active: true }, dono);
  s.users.unlock(caixa.id, dono);

  const ana = s.customers.create({ name: "Ana Teste", phone: "11999990000", address: "Rua Teste, 1" });
  const o1 = s.orders.create({ type: "delivery", customerId: ana.id, items: [{ productId: lasanha.id }, { productId: lasanha.id }] });
  s.orders.update(o1.id, { discountCents: 500 }, dono);
  s.orders.cancelItem(o1.id, o1.items[0]!.id, { reason: "cliente desistiu" }, dono.id);
  s.orders.close(o1.id, { discountCents: 300, payments: [{ method: "pix", amountCents: 5000 - 300 }] }, dono.id);
  const o2 = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  s.orders.cancel(o2.id, { reason: "lançado errado" }, dono.id);

  const m = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  deliver(s, m.id);
  s.bills.update(m.billId!, { discountCents: 1000 }, dono);
  s.bills.close(m.billId!, { discountCents: 0, payments: [{ method: "pix", amountCents: 5500 }] }, dono.id);

  const session = s.cash.current()!;
  s.cash.close({ countedCents: session.totals.expectedCashCents }, dono.id);
  s.cash.open({ openingCents: 5000 }, dono.id);

  const all = s.audit.list({ pageSize: 200 }).items;
  const actions = all.map((e) => e.action);
  for (const a of [
    "usuario.criar",
    "usuario.editar",
    "usuario.perfil",
    "usuario.desativar",
    "usuario.ativar",
    "usuario.senha",
    "usuario.desbloquear",
    "item.cancelar",
    "pedido.cancelar",
    "desconto.pedido",
    "desconto.conta",
    "caixa.fechar",
    "caixa.abrir",
  ] as const) {
    assert.ok(actions.includes(a), a);
  }
  const perfil = all.find((e) => e.action === "usuario.perfil")!;
  assert.deepEqual(perfil.details, { from: "caixa", to: "garcom" });
  assert.equal(perfil.userName, "Dono");
  assert.deepEqual(all.filter((e) => e.action === "desconto.conta").map((e) => e.details), [
    { fromCents: 1000, toCents: 0 },
    { fromCents: 0, toCents: 1000 },
  ]);
  // Nada de nome, telefone, endereço ou motivo digitado na trilha
  const json = JSON.stringify(all);
  for (const p of ["Ana Teste", "11999990000", "Rua Teste", "Caixa 2", "desistiu", "lançado errado"]) {
    assert.ok(!json.includes(p), p);
  }
});

test("trilha pela API: só dono/gerente, filtros por ação/usuário/data e paginação", async () => {
  const api = await startApi();
  try {
    const caixaId = api.services.users.list().find((u) => u.username === "caixa")!.id;
    const gerente = await api.as("gerente");
    for (let i = 0; i < 3; i++) assert.equal((await gerente.post(`/users/${caixaId}/unlock`)).status, 204);
    for (const role of ["caixa", "garcom", "cozinha"] as const) {
      assert.equal((await (await api.as(role)).get("/audit")).status, 403, role);
    }
    const gerenteId = api.services.users.list().find((u) => u.username === "gerente")!.id;
    const page = await gerente.get(`/audit?action=usuario.desbloquear&userId=${gerenteId}&pageSize=2&page=1`);
    assert.equal(page.status, 200);
    assert.equal(page.body.total, 3);
    assert.equal(page.body.items.length, 2);
    assert.equal(page.body.items[0].userName, "gerente");
    assert.equal((await gerente.get(`/audit?action=usuario.desbloquear&pageSize=2&page=2`)).body.items.length, 1);
    assert.equal((await gerente.get("/audit?from=2000-01-01&to=2000-01-02")).body.total, 0);
    assert.equal((await gerente.get("/audit?action=inventada")).status, 400);
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Direitos do titular: exportar e anonimizar
// ---------------------------------------------------------------------------

/** Cliente com uma compra de delivery paga, um carimbo e um pedido de mesa pago. */
function customerWithHistory() {
  const ctx = setup();
  const { s, lasanha, refrigerante, mesa1 } = ctx;
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  s.loyalty.updateSettings({ active: true, stampsRequired: 2, rewardProductId: refrigerante.id });
  const ana = s.customers.create({
    name: "Ana Teste",
    phone: "11999990000",
    email: "ana@example.com",
    address: "Rua Teste, 1",
    addressNotes: "fundos",
    birthDate: "1990-01-01",
    notes: "prefere sem cebola",
    loyaltyConsent: true,
    marketingConsent: true,
  });
  const o = s.orders.create({ type: "delivery", customerId: ana.id, items: [{ productId: lasanha.id }] });
  s.orders.close(o.id, { payments: [{ method: "pix", amountCents: o.totals.totalCents }] });
  const m = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.bills.update(m.billId!, { customerId: ana.id });
  s.bills.addTab(m.billId!, { label: "Ana", customerId: ana.id });
  deliver(s, m.id);
  const bill = s.bills.close(m.billId!, { payments: [{ method: "pix", amountCents: 5500 }] });
  return { ...ctx, dono, ana, orderId: o.id, billId: bill.bill.id };
}

test("exportar: cadastro, consentimentos, fidelidade, pedidos, contas e pagamentos; fica na trilha", () => {
  const { s, dono, ana, orderId, billId } = customerWithHistory();
  const e = s.customers.export(ana.id, dono);
  assert.equal(e.customer.phone, "11999990000");
  assert.ok(e.consents.loyalty && e.consents.marketing);
  assert.equal(e.loyalty.rewards.length, 1); // 2 compras = cartão completo
  assert.equal(e.loyalty.stamps.length, 2);
  assert.deepEqual(e.orders.map((o) => o.id), [orderId, ...e.orders.slice(1).map((o) => o.id)]);
  assert.equal(e.orders[0]!.items[0]!.product, "Lasanha");
  assert.equal(e.orders[0]!.paidCents, 5000);
  assert.deepEqual(e.bills.map((b) => b.id), [billId]);
  assert.equal(e.history.purchases, 2);
  assert.ok(e.receivables.length >= 2);
  const log = s.audit.list({ action: "cliente.exportar" }).items[0]!;
  assert.equal(log.entityId, ana.id);
  assert.equal(log.userId, dono.id);
});

test("anonimizar: apaga contato e fidelidade, troca as cópias nos pedidos e contas, mantém os valores", () => {
  const { s, db, dono, ana, orderId, billId } = customerWithHistory();
  const totalBefore = (db.prepare("SELECT SUM(amount_cents) AS v FROM receivables").get() as { v: number }).v;
  const c = s.customers.anonymize(ana.id, dono, { reason: "pedido_do_titular" });
  assert.equal(c.name, `Cliente anonimizado #${ana.id}`);
  for (const k of ["phone", "email", "address", "addressNotes", "birthDate", "notes", "loyaltyConsentAt", "marketingConsentAt"] as const) {
    assert.equal(c[k], null, k);
  }
  assert.equal(c.active, false);
  assert.ok(c.anonymizedAt);
  const order = db.prepare("SELECT customer_name, customer_phone, delivery_address FROM orders WHERE id = ?").get(orderId);
  assert.deepEqual({ ...order }, { customer_name: "Cliente anonimizado", customer_phone: null, delivery_address: null });
  assert.equal((db.prepare("SELECT customer_name FROM table_bills WHERE id = ?").get(billId) as any).customer_name, "Cliente anonimizado");
  assert.equal((db.prepare("SELECT label FROM bill_tabs WHERE customer_id = ?").get(ana.id) as any).label, "Cliente anonimizado");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM receivables WHERE customer_name = 'Ana Teste'").get() as any).n, 0);
  // Prêmio não resgatado sai com os carimbos que o formaram
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM loyalty_stamps WHERE customer_id = ?").get(ana.id) as any).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM loyalty_rewards WHERE customer_id = ?").get(ana.id) as any).n, 0);
  // Vendas e valores ficam
  assert.equal((db.prepare("SELECT SUM(amount_cents) AS v FROM receivables").get() as { v: number }).v, totalBefore);
  assert.equal(s.customers.history(ana.id).purchases, 2);
  // Some da busca (até com includeInactive) e não volta
  assert.equal(s.customers.list({ q: "Ana" }).length, 0);
  assert.equal(s.customers.list({ includeInactive: true }).length, 0);
  assert.throws(() => s.customers.update(ana.id, { active: true }), /anonimizado não pode ser alterado/);
  assert.throws(() => s.customers.update(ana.id, { phone: "11999990000" }), /anonimizado/);
  assert.throws(() => s.customers.setConsents(ana.id, { loyalty: true }, dono), /anonimizado/);
  assert.throws(() => s.customers.anonymize(ana.id, dono, { reason: "outro" }), /já foi anonimizado/);
  // O telefone fica livre para um cadastro novo
  assert.ok(s.customers.create({ name: "Ana de novo", phone: "11999990000" }).id);
  const log = s.audit.list({ action: "cliente.anonimizar" }).items[0]!;
  assert.equal(log.userId, dono.id);
  assert.deepEqual(log.details, { reason: "pedido_do_titular", stampsRemoved: 2, rewardsRemoved: 1, rewardsKept: 0 });
});

test("anonimizar: recusa (409) com fiado em aberto ou pedido em andamento", () => {
  const { s, lasanha } = setup();
  const bia = s.customers.create({ name: "Bia Teste", phone: "11988887777" });
  const o = s.orders.create({ type: "balcao", customerId: bia.id, items: [{ productId: lasanha.id }] });
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const why = { reason: "pedido_do_titular" } as const;
  assert.throws(() => s.customers.anonymize(bia.id, dono, why), (e: any) => e.status === 409 && /andamento/.test(e.message));
  s.orders.close(o.id, { payments: [{ method: "fiado", amountCents: 5000 }] });
  assert.throws(() => s.customers.anonymize(bia.id, dono, why), (e: any) => e.status === 409 && /exige cliente identificado/.test(e.message));
  assert.equal(s.customers.get(bia.id).phone, "11988887777"); // nada mudou
  // Qualquer forma com requires_customer bloqueia (não só "fiado")
  s.paymentMethods.create({ code: "convenio", name: "Convênio", settlementDays: 30, requiresCustomer: true });
  const caio = s.customers.create({ name: "Caio Teste" });
  const o2 = s.orders.create({ type: "balcao", customerId: caio.id, items: [{ productId: lasanha.id }] });
  s.orders.close(o2.id, { payments: [{ method: "convenio", amountCents: 5000 }] });
  assert.throws(() => s.customers.anonymize(caio.id, dono, why), /exige cliente identificado/);
  assert.equal(s.customers.history(caio.id).openTabCents, 5000);
});

test("exportar e consentimentos pela API: dono e gerente; anonimizar: só o dono, com motivo", async () => {
  const api = await startApi();
  try {
    const c = api.services.customers.create({ name: "Cliente Teste", phone: "11977776666" });
    for (const role of ["caixa", "garcom", "cozinha"] as const) {
      const u = await api.as(role);
      assert.equal((await u.get(`/customers/${c.id}/export`)).status, 403, role);
      assert.equal((await u.post(`/customers/${c.id}/anonymize`)).status, 403, role);
      assert.equal((await u.put(`/customers/${c.id}/consents`, { loyalty: true })).status, 403, role);
    }
    const gerente = await api.as("gerente");
    const consent = await gerente.put(`/customers/${c.id}/consents`, { marketing: true });
    assert.equal(consent.status, 200);
    assert.ok(consent.body.marketingConsentAt);
    assert.equal((await gerente.put(`/customers/${c.id}/consents`, {})).status, 400);
    const exp = await gerente.get(`/customers/${c.id}/export`);
    assert.equal(exp.status, 200);
    assert.match(exp.headers.get("content-disposition") ?? "", /attachment; filename="cliente-\d+\.json"/);
    // Gerente exporta e corrige, mas não anonimiza
    assert.equal((await gerente.patch(`/customers/${c.id}`, { name: "Cliente Corrigido" })).status, 200);
    assert.equal((await gerente.post(`/customers/${c.id}/anonymize`, { reason: "pedido_do_titular" })).status, 403);
    const dono = await api.as("dono");
    assert.equal((await dono.post(`/customers/${c.id}/anonymize`, {})).status, 400); // sem motivo
    assert.equal((await dono.post(`/customers/${c.id}/anonymize`, { reason: "porque sim" })).status, 400);
    const personal = await dono.post(`/customers/${c.id}/anonymize`, { reason: "outro", note: "ligou do 11 97777-6666" });
    assert.equal(personal.status, 400);
    assert.equal((await dono.post(`/customers/${c.id}/anonymize`, { reason: "outro", note: "x".repeat(101) })).status, 400);
    const an = await dono.post(`/customers/${c.id}/anonymize`, { reason: "outro", note: "pedido no balcão" });
    assert.equal(an.status, 200);
    assert.equal(an.body.phone, null);
    const log = api.services.audit.list({ action: "cliente.anonimizar" }).items[0]!;
    assert.deepEqual(log.details, { reason: "outro", note: "pedido no balcão", stampsRemoved: 0, rewardsRemoved: 0, rewardsKept: 0 });
    assert.equal(log.username, "dono");
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Retenção automática
// ---------------------------------------------------------------------------

test("retenção: anonimiza quem não compra há mais de 1 ano, pula fiado, apaga trilha de 5+ anos (relógio injetado)", () => {
  const { s, db, lasanha } = setup();
  let clock = Date.now();
  const privacy = new PrivacyService(db, { customers: s.customers, audit: s.audit, users: s.users }, { now: () => clock, guardMin: 0 });

  const recente = s.customers.create({ name: "Comprou faz pouco" });
  const nunca = s.customers.create({ name: "Nunca comprou" });
  const fiado = s.customers.create({ name: "Tem fiado" });
  const velho = s.customers.create({ name: "Comprou faz tempo" });
  const o = s.orders.create({ type: "balcao", customerId: recente.id, items: [{ productId: lasanha.id }] });
  s.orders.close(o.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  const f = s.orders.create({ type: "balcao", customerId: fiado.id, items: [{ productId: lasanha.id }] });
  s.orders.close(f.id, { payments: [{ method: "fiado", amountCents: 5000 }] });
  const v = s.orders.create({ type: "balcao", customerId: velho.id, items: [{ productId: lasanha.id }] });
  s.orders.close(v.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  // Trilha: um registro de 6 anos atrás (sai na faxina) e um de 2 anos (fica: prazo de 5 anos)
  s.audit.record({ userId: null, action: "caixa.abrir", entity: "caixa", at: new Date(clock - 6 * 365 * DAY).toISOString() });
  s.audit.record({ userId: null, action: "caixa.fechar", entity: "caixa", at: new Date(clock - 730 * DAY).toISOString() });
  // Mais registros recentes: a faxina de 1 em 7 fica abaixo da trava da trilha (20%)
  for (let i = 0; i < 5; i++) s.audit.record({ userId: null, action: "caixa.abrir", entity: "caixa" });
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });

  // Ainda dentro do prazo: ninguém sai
  clock += (CUSTOMER_RETENTION_DAYS - 1) * DAY;
  const first = privacy.runRetention(null);
  assert.equal(first.anonymized, 0);
  assert.equal(first.auditPurged, 1); // só o de 6 anos

  // Um ano e um dia depois; a compra do "recente" foi há 30 dias (relógio do teste)
  clock = Date.now() + (CUSTOMER_RETENTION_DAYS + 1) * DAY;
  const recentSale = new Date(clock - 30 * DAY).toISOString();
  db.prepare("UPDATE orders SET closed_at = ? WHERE id = ?").run(recentSale, o.id);
  db.prepare("UPDATE receivables SET created_at = ? WHERE order_id = ?").run(recentSale, o.id);
  // 3 candidatos, mas o do fiado não seria anonimizado: 2 de 4 clientes (> 20%) trava
  const held = privacy.runRetention(null);
  assert.equal(held.blocked?.reason, "volume");
  assert.equal(held.anonymized, 0);
  assert.equal(s.customers.get(nunca.id).anonymizedAt, null);
  assert.equal(s.audit.list({ action: "retencao.travada" }).items[0]!.details!.candidates, 2);
  const r = privacy.runRetention(dono, { force: true });
  assert.equal(r.blocked, null);
  assert.equal(r.anonymized, 2); // "nunca comprou" e "comprou faz tempo"
  assert.equal(r.skipped, 1); // fiado em aberto
  assert.equal(r.failed, 0);
  assert.equal(s.audit.list({ action: "caixa.fechar" }).total, 1); // o de 2 anos ficou
  assert.ok(s.customers.get(nunca.id).anonymizedAt);
  assert.ok(s.customers.get(velho.id).anonymizedAt);
  assert.equal(s.customers.get(recente.id).anonymizedAt, null);
  assert.equal(s.customers.get(fiado.id).anonymizedAt, null);
  const logs = s.audit.list({ action: "cliente.anonimizar" }).items;
  assert.equal(logs.length, 2);
  assert.deepEqual(logs[0]!.details, { reason: "retencao", automatic: true, stampsRemoved: 0, rewardsRemoved: 0, rewardsKept: 0 });
  assert.equal(logs[0]!.userId, dono.id); // rodada forçada pelo dono
  assert.equal(s.audit.list({ action: "retencao.executar" }).items[0]!.details!.anonymized, 2);
  // Segunda rodada: nada novo (anonimizado não entra de novo)
  assert.equal(privacy.runRetention(null).anonymized, 0);
  // Relógio voltou para antes da última rodada: trava, nem com poucos candidatos roda sozinha
  clock -= 10 * DAY;
  assert.equal(privacy.runRetention(null).blocked?.reason, "relogio");
});

test("retenção: relógio adiantado uma vez não trava para sempre; salto de mais de 30 dias trava; force só o dono", () => {
  const { s, db } = setup();
  let clock = Date.now();
  const privacy = new PrivacyService(db, { customers: s.customers, audit: s.audit, users: s.users }, { now: () => clock, guardMin: 0 });
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const gerente = s.users.create({ name: "Gerente", username: "gerente", password: PASSWORD, role: "gerente" }, dono);
  s.customers.create({ name: "Cliente Teste" });
  assert.equal(privacy.runRetention(null).blocked, null);

  // Relógio adiantado 10 dias: roda (dentro dos 30) e grava a rodada no "futuro"
  clock += 10 * DAY;
  assert.equal(privacy.runRetention(null).blocked, null);
  // Relógio corrigido: trava por relógio; o gerente não força, o dono sim
  clock -= 9 * DAY;
  assert.equal(privacy.runRetention(null).blocked?.reason, "relogio");
  assert.throws(() => privacy.runRetention(gerente, { force: true }), (e: any) => e.status === 403 && /Só o dono/.test(e.message));
  assert.equal(privacy.runRetention(dono, { force: true }).blocked, null);
  // A rodada forçada reinicia a referência: a rodada "do futuro" não trava mais
  clock += DAY;
  assert.equal(privacy.runRetention(null).blocked, null);

  // Salto para frente: mais de 30 dias depois da última rodada
  clock += 31 * DAY;
  const jump = privacy.runRetention(null);
  assert.equal(jump.blocked?.reason, "salto");
  assert.match(jump.blocked!.message, /31 dias/);
  assert.equal(privacy.runRetention(gerente).blocked?.reason, "salto"); // a manual também mostra o aviso
  assert.equal(privacy.runRetention(dono, { force: true }).blocked, null);
  clock += DAY;
  assert.equal(privacy.runRetention(null).blocked, null);
});

test("retenção: trava quando a faxina apagaria mais de 20% da trilha; volume conta só quem seria anonimizado", () => {
  const { s, db, lasanha } = setup();
  const clock = Date.now();
  const privacy = new PrivacyService(db, { customers: s.customers, audit: s.audit, users: s.users }, { now: () => clock, guardMin: 0 });
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const old = new Date(clock - 6 * 365 * DAY).toISOString();
  for (let i = 0; i < 3; i++) s.audit.record({ userId: null, action: "caixa.abrir", entity: "caixa", at: old });
  // caixa aberto e dono criado (2 recentes) + 3 antigos: 60% sairia
  const t = privacy.runRetention(null);
  assert.equal(t.blocked?.reason, "trilha");
  assert.equal(s.audit.list({ action: "caixa.abrir", pageSize: 200 }).total, 4); // nada apagado
  assert.equal(privacy.runRetention(dono, { force: true }).auditPurged, 3);

  // Volume: 4 clientes antigos, 3 com pedido em andamento (seriam pulados): só 1 conta.
  // 1 de 4 (25%) trava; com um cliente inativo (não anonimizado) no denominador, 1 de 5 (20%) não.
  const ids = [1, 2, 3, 4].map((i) => s.customers.create({ name: `Cliente ${i}` }).id);
  db.prepare("UPDATE customers SET created_at = ?").run(new Date(clock - 800 * DAY).toISOString());
  for (const id of ids.slice(0, 3)) s.orders.create({ type: "balcao", customerId: id, items: [{ productId: lasanha.id }] });
  const v = privacy.runRetention(null);
  assert.equal(v.blocked?.reason, "volume");
  assert.equal(v.blocked?.candidates, 1);
  assert.equal(v.blocked?.activeCustomers, 4);
  const inativo = s.customers.create({ name: "Inativo Novo" });
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(inativo.id);
  const r = privacy.runRetention(null);
  assert.equal(r.blocked, null);
  assert.equal(r.anonymized, 1);
  assert.equal(r.skipped, 3);
});

test("retenção pela API: só dono/gerente, devolve quantos foram anonimizados", async () => {
  const api = await startApi();
  try {
    const c = api.services.customers.create({ name: "Cliente Antigo" });
    api.services.customers.create({ name: "Cliente Novo" });
    // cadastro de 2 anos atrás, sem compras
    api.db.prepare("UPDATE customers SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 730 * DAY).toISOString(), c.id);
    assert.equal((await (await api.as("caixa")).post("/privacy/retention/run")).status, 403);
    const gerente = await api.as("gerente");
    // 1 de 2 clientes ativos é mais de 20%, mas fica abaixo do piso (RETENTION_GUARD_MIN):
    // base pequena não trava. A trava por volume é testada com relógio injetado acima.
    // force só o dono: o gerente leva 403
    assert.equal((await gerente.post("/privacy/retention/run", { force: true })).status, 403);
    const res = await gerente.post("/privacy/retention/run");
    assert.equal(res.status, 200);
    assert.equal(res.body.blocked, null);
    assert.equal(res.body.anonymized, 1);
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Consentimento da fidelidade e de marketing
// ---------------------------------------------------------------------------

test("fidelidade só com consentimento; revogar apaga carimbos pendentes e prêmios não resgatados; fica na trilha", () => {
  const { s, lasanha, refrigerante } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  s.loyalty.updateSettings({ active: true, stampsRequired: 2, rewardProductId: refrigerante.id });
  const ana = s.customers.create({ name: "Ana Teste" });
  assert.equal(ana.loyaltyConsentAt, null);
  assert.equal(ana.marketingConsentAt, null);
  const buy = () => {
    const o = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
    return s.orders.close(o.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  };
  buy();
  assert.equal(s.loyalty.card(ana.id).totalStamps, 0);
  assert.equal(s.loyalty.card(ana.id).consent, false);

  const on = s.customers.setConsents(ana.id, { loyalty: true, marketing: true }, dono);
  assert.ok(on.loyaltyConsentAt && on.marketingConsentAt);
  // Ligar de novo mantém a data original
  assert.equal(s.customers.setConsents(ana.id, { loyalty: true }, dono).loyaltyConsentAt, on.loyaltyConsentAt);
  buy();
  const { loyaltyReward } = buy();
  assert.ok(loyaltyReward);

  // Revogou: o prêmio não resgatado e os carimbos somem na hora; não ganha carimbo novo
  s.customers.setConsents(ana.id, { loyalty: false }, dono);
  buy();
  assert.equal(s.loyalty.card(ana.id).totalStamps, 0);
  assert.equal(s.loyalty.rewards(ana.id).length, 0);
  const o = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.redeemReward(o.id, loyaltyReward!.id), /não encontrado|não aceitou/);

  const logs = s.audit.list({ pageSize: 200 }).items.filter((e) => e.action.startsWith("consentimento."));
  assert.deepEqual(
    logs.map((e) => [e.action, e.details]).reverse(),
    [
      ["consentimento.fidelidade", { granted: true }],
      ["consentimento.marketing", { granted: true }],
      ["consentimento.fidelidade", { granted: false, stampsRemoved: 2, rewardsRemoved: 1, rewardsKept: 0 }],
    ],
  );
  // Consentimento no cadastro (checkbox da tela) também registra data e trilha
  const bia = s.customers.create({ name: "Bia Teste", loyaltyConsent: true });
  assert.ok(bia.loyaltyConsentAt);
  assert.equal(s.audit.list({ action: "consentimento.fidelidade" }).items[0]!.entityId, bia.id);
});

// ---------------------------------------------------------------------------
// 7. Sessão em cookie HttpOnly + CSRF
// ---------------------------------------------------------------------------

async function rawApi(opts: { cookieSecure?: boolean } = {}) {
  const { app, services } = createApp(openDatabase(":memory:"), opts);
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { services, base, close: () => server.close() };
}

test("login e setup mandam o cookie mdf_session (HttpOnly, SameSite=Strict, Path=/, Max-Age); Secure com COOKIE_SECURE", async () => {
  const api = await rawApi();
  try {
    const setupRes = await fetch(`${api.base}/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Dono", username: "dono", password: PASSWORD }),
    });
    assert.equal(setupRes.status, 201);
    const setupCookie = setupRes.headers.getSetCookie()[0] ?? "";
    assert.match(setupCookie, /^mdf_session=[\w-]{20,};/);
    const login = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "dono", password: PASSWORD }),
    });
    const cookie = login.headers.getSetCookie()[0] ?? "";
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Max-Age=43200/);
    assert.doesNotMatch(cookie, /Secure/);
  } finally {
    api.close();
  }
  const secure = await rawApi({ cookieSecure: true });
  try {
    secure.services.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
    const login = await fetch(`${secure.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "dono", password: PASSWORD }),
    });
    assert.match(login.headers.getSetCookie()[0] ?? "", /Secure/);
  } finally {
    secure.close();
  }
});

test("cookie: autentica; fora de GET exige X-Requested-With (CSRF); logout apaga o cookie e a sessão", async () => {
  const api = await rawApi();
  try {
    api.services.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
    api.services.cash.open({ openingCents: 0 });
    const login = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "dono", password: PASSWORD }),
    });
    const cookie = (login.headers.getSetCookie()[0] ?? "").split(";")[0]!;
    const me = await fetch(`${api.base}/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).username, "dono");

    const body = JSON.stringify({ name: "Cliente Teste" });
    const noHeader = await fetch(`${api.base}/customers`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body });
    assert.equal(noHeader.status, 403);
    const wrong = await fetch(`${api.base}/customers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-requested-with": "XMLHttpRequest" },
      body,
    });
    assert.equal(wrong.status, 403);
    const ok = await fetch(`${api.base}/customers`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-requested-with": "massa-de-forno" },
      body,
    });
    assert.equal(ok.status, 201);
    // Bearer não precisa do cabeçalho (não é mandado sozinho pelo navegador)
    const token = (await login.json()).token;
    const bearer = await fetch(`${api.base}/customers`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Outro Teste" }),
    });
    assert.equal(bearer.status, 201);

    // Logout pelo cookie também exige o cabeçalho
    assert.equal((await fetch(`${api.base}/auth/logout`, { method: "POST", headers: { cookie } })).status, 403);
    const out = await fetch(`${api.base}/auth/logout`, { method: "POST", headers: { cookie, "x-requested-with": "massa-de-forno" } });
    assert.equal(out.status, 204);
    assert.match(out.headers.getSetCookie()[0] ?? "", /^mdf_session=;.*Expires=Thu, 01 Jan 1970/);
    assert.equal((await fetch(`${api.base}/auth/me`, { headers: { cookie } })).status, 401);
    // Sem login nenhum, o logout só limpa o cookie
    assert.equal((await fetch(`${api.base}/auth/logout`, { method: "POST" })).status, 204);
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 8. Aviso de privacidade
// ---------------------------------------------------------------------------

test("aviso de privacidade: GET /public/privacy sem login; contato (e-mail ou telefone) editado por dono/gerente", async () => {
  const api = await startApi();
  try {
    const pub = await api.call("GET", "/public/privacy");
    assert.equal(pub.status, 200);
    assert.deepEqual(pub.body, { contact: null, customerRetentionDays: 365 });
    assert.equal((await api.call("PUT", "/settings/privacy-contact", { contact: "x" })).status, 401);
    assert.equal((await (await api.as("garcom")).put("/settings/privacy-contact", { contact: "x" })).status, 403);
    const gerente = await api.as("gerente");
    assert.equal((await gerente.put("/settings/privacy-contact", { contact: "a".repeat(121) })).status, 400);
    for (const bad of ["fale com o João", "1234", "ana@", "(11) 9999"]) {
      const r = await gerente.put("/settings/privacy-contact", { contact: bad });
      assert.equal(r.status, 400, bad);
      assert.match(r.body.issues[0].message, /e-mail .* ou um telefone\/WhatsApp/);
    }
    assert.equal((await gerente.put("/settings/privacy-contact", { contact: "+55 (11) 99999-0000" })).status, 200);
    const ok = await gerente.put("/settings/privacy-contact", { contact: "  privacidade@example.com  " });
    assert.equal(ok.status, 200);
    assert.equal((await api.call("GET", "/public/privacy")).body.contact, "privacidade@example.com");
    // Vazio volta a "sem contato"
    assert.equal((await gerente.put("/settings/privacy-contact", { contact: "" })).body.contact, null);
    const logs = api.services.audit.list({ action: "privacidade.contato" }).items;
    // Contato institucional: a trilha guarda o anterior e o novo
    assert.deepEqual(logs.map((e) => e.details), [
      { from: "privacidade@example.com", to: null },
      { from: "+55 (11) 99999-0000", to: "privacidade@example.com" },
      { from: null, to: "+55 (11) 99999-0000" },
    ]);
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 9. Cancelamento de conta a receber
// ---------------------------------------------------------------------------

test("cancelar conta a receber: só dono/gerente, com motivo; guarda quem/quando/por quê; trilha sem nome do cliente", () => {
  const { s, lasanha } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const caixa = s.users.create({ name: "Caixa", username: "caixa", password: PASSWORD, role: "caixa" }, dono);
  const gerente = s.users.create({ name: "Gerente", username: "gerente", password: PASSWORD, role: "gerente" }, dono);
  const bia = s.customers.create({ name: "Bia Teste" });
  const o = s.orders.create({ type: "balcao", customerId: bia.id, items: [{ productId: lasanha.id }] });
  const r = s.orders.close(o.id, { payments: [{ method: "fiado", amountCents: 5000 }] }).receivables[0]!;
  assert.throws(() => s.receivables.cancel(r.id, { reason: "perdoado" }, caixa), (e: any) => e.status === 403);
  assert.throws(() => s.receivables.cancel(r.id, {} as { reason: string }, gerente), /motivo/);
  assert.throws(() => s.receivables.cancel(r.id, { reason: "   " }, gerente), /motivo/);
  assert.throws(() => s.receivables.cancel(r.id, { reason: "x".repeat(201) }, gerente), /200/);
  const c = s.receivables.cancel(r.id, { reason: "lançado por engano" }, gerente);
  assert.equal(c.status, "cancelada");
  assert.equal(c.canceledBy, gerente.id);
  assert.ok(c.canceledAt);
  assert.equal(c.cancelReason, "lançado por engano");
  const log = s.audit.list({ action: "recebivel.cancelar" }).items[0]!;
  assert.equal(log.entity, "recebivel");
  assert.equal(log.entityId, r.id);
  assert.deepEqual(log.details, { amountCents: 5000, paymentMethod: "fiado" });
  assert.ok(!JSON.stringify(log).includes("Bia"));
  assert.ok(!JSON.stringify(log).includes("engano"));
  // Não cancela duas vezes
  assert.throws(() => s.receivables.cancel(r.id, { reason: "de novo" }, dono), (e: any) => e.status === 409);
});

test("cancelar conta a receber pela API: caixa 403; gerente sem motivo 400, com motivo 200", async () => {
  const api = await startApi();
  try {
    const rec = api.services.receivables.create({ description: "Encomenda", paymentMethod: "outros", amountCents: 1000, dueDate: "2099-01-01" });
    assert.equal((await (await api.as("caixa")).post(`/receivables/${rec.id}/cancel`, { reason: "x" })).status, 403);
    const gerente = await api.as("gerente");
    assert.equal((await gerente.post(`/receivables/${rec.id}/cancel`, {})).status, 400);
    const ok = await gerente.post(`/receivables/${rec.id}/cancel`, { reason: "cliente desistiu" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.cancelReason, "cliente desistiu");
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 10. Anonimização completa e rastro
// ---------------------------------------------------------------------------

test("anonimizar: textos digitados viram [anonimizado], prêmio resgatado fica, só o dono, secure_delete ligado", () => {
  const { s, db, lasanha, refrigerante, mesa1 } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const gerente = s.users.create({ name: "Gerente", username: "gerente", password: PASSWORD, role: "gerente" }, dono);
  s.loyalty.updateSettings({ active: true, stampsRequired: 2, rewardProductId: refrigerante.id });
  const ana = s.customers.create({ name: "Ana Teste", phone: "11999990000", loyaltyConsent: true });
  const buy = (notes?: string) => {
    const o = s.orders.create({ type: "balcao", customerId: ana.id, notes, items: [{ productId: lasanha.id, notes: "sem cebola, Ana" }] });
    return s.orders.close(o.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  };
  buy("chamar a Ana");
  const { loyaltyReward } = buy();
  // Resgata o prêmio num pedido pago (fica como venda); esse pedido e a conta de mesa abaixo
  // dão os carimbos 3 e 4, que liberam um 2º prêmio (não resgatado: sai na anonimização)
  const red = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  s.orders.redeemReward(red.id, loyaltyReward!.id);
  s.orders.close(red.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  // Pedido cancelado com motivo que cita a pessoa
  const canc = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  s.orders.cancel(canc.id, { reason: "Ana desistiu" }, dono.id);
  // Conta de mesa dela, com observação, e uma comanda com o nome
  const m = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.bills.update(m.billId!, { customerId: ana.id, notes: "aniversário da Ana" });
  s.bills.addTab(m.billId!, { label: "Ana", customerId: ana.id });
  deliver(s, m.id);
  s.bills.close(m.billId!, { payments: [{ method: "pix", amountCents: 5500 }] });
  db.prepare("UPDATE receivables SET notes = 'Ana pagou' WHERE customer_id = ?").run(ana.id);
  const totalBefore = (db.prepare("SELECT SUM(amount_cents) AS v FROM receivables").get() as any).v;

  assert.throws(() => s.customers.anonymize(ana.id, gerente, { reason: "pedido_do_titular" }), (e: any) => e.status === 403);
  assert.throws(() => s.customers.anonymize(ana.id, dono, { reason: "x" } as any), /motivo/);
  s.customers.anonymize(ana.id, dono, { reason: "pedido_do_titular", note: "pedido por e-mail" });

  const json = JSON.stringify({
    orders: db.prepare("SELECT * FROM orders").all(),
    items: db.prepare("SELECT * FROM order_items").all(),
    bills: db.prepare("SELECT * FROM table_bills").all(),
    tabs: db.prepare("SELECT * FROM bill_tabs").all(),
    receivables: db.prepare("SELECT * FROM receivables").all(),
  });
  assert.ok(!json.includes("Ana"), json);
  const orderNotes = db.prepare("SELECT notes, cancel_reason FROM orders WHERE customer_id = ? ORDER BY id").all(ana.id) as any[];
  assert.equal(orderNotes[0].notes, "[anonimizado]");
  assert.equal(orderNotes[1].notes, null); // vazio continua vazio
  assert.ok(orderNotes.some((o) => o.cancel_reason === "[anonimizado]"));
  assert.equal((db.prepare("SELECT notes FROM table_bills WHERE customer_id = ?").get(ana.id) as any).notes, "[anonimizado]");
  // Valores ficam
  assert.equal((db.prepare("SELECT SUM(amount_cents) AS v FROM receivables").get() as any).v, totalBefore);
  // Prêmio resgatado fica, ligado ao item; o carimbo pendente sai
  const rewards = db.prepare("SELECT status, order_item_id FROM loyalty_rewards WHERE customer_id = ?").all(ana.id) as any[];
  assert.equal(rewards.length, 1);
  assert.equal(rewards[0].status, "resgatado");
  assert.ok(rewards[0].order_item_id);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM loyalty_stamps WHERE customer_id = ? AND reward_id IS NULL").get(ana.id) as any).n, 0);
  const log = s.audit.list({ action: "cliente.anonimizar" }).items[0]!;
  assert.deepEqual(log.details, { reason: "pedido_do_titular", note: "pedido por e-mail", stampsRemoved: 2, rewardsRemoved: 1, rewardsKept: 1 });
  assert.equal((db.prepare("PRAGMA secure_delete").get() as any).secure_delete, 1);
});

test("revogar a fidelidade depois de resgatar: prêmio resgatado fica; pendentes e não resgatados saem", () => {
  const { s, db, lasanha, refrigerante } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  s.loyalty.updateSettings({ active: true, stampsRequired: 2, rewardProductId: refrigerante.id });
  const ana = s.customers.create({ name: "Ana Teste", loyaltyConsent: true });
  const buy = () => {
    const o = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
    return s.orders.close(o.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  };
  buy();
  const first = buy().loyaltyReward!;
  const red = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  s.orders.redeemReward(red.id, first.id);
  s.orders.close(red.id, { payments: [{ method: "pix", amountCents: 5000 }] }); // carimbo 3
  buy(); // carimbo 4 -> segundo prêmio (disponível)
  buy(); // carimbo 5 (pendente)
  s.customers.setConsents(ana.id, { loyalty: false }, dono);
  const rewards = s.loyalty.rewards(ana.id);
  assert.deepEqual(rewards.map((r) => r.status), ["resgatado"]);
  // Ficam só os 2 carimbos do prêmio resgatado
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM loyalty_stamps WHERE customer_id = ?").get(ana.id) as any).n, 2);
  const log = s.audit.list({ action: "consentimento.fidelidade" }).items[0]!;
  assert.deepEqual(log.details, { granted: false, stampsRemoved: 3, rewardsRemoved: 1, rewardsKept: 1 });
});

test("revogar a fidelidade: 409 com prêmio em pedido em andamento; sem consentimento o prêmio liberado é apagado; prévia no cartão", () => {
  const { s, db, lasanha, refrigerante } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  s.loyalty.updateSettings({ active: true, stampsRequired: 2, rewardProductId: refrigerante.id });
  const ana = s.customers.create({ name: "Ana Teste", loyaltyConsent: true });
  const buy = () => {
    const o = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
    return s.orders.close(o.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  };
  buy();
  const reward = buy().loyaltyReward!;
  buy(); // 1 carimbo pendente
  assert.deepEqual(s.loyalty.card(ana.id).revokeWouldRemove, { stamps: 3, rewards: 1 });

  // Prêmio num pedido em andamento: não revoga
  const o = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  s.orders.redeemReward(o.id, reward.id);
  assert.throws(
    () => s.customers.setConsents(ana.id, { loyalty: false }, dono),
    (e: any) => e.status === 409 && /pedido em andamento/.test(e.message),
  );
  assert.ok(s.customers.get(ana.id).loyaltyConsentAt);

  // Com consentimento, cancelar o pedido devolve o prêmio
  s.orders.cancel(o.id, { reason: "teste" }, dono.id);
  assert.equal(s.loyalty.getReward(reward.id).status, "disponivel");

  // Sem consentimento (ex.: gravado por outro caminho), o prêmio liberado é apagado com os carimbos
  const o2 = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  const withReward = s.orders.redeemReward(o2.id, reward.id);
  db.prepare("UPDATE customers SET loyalty_consent_at = NULL WHERE id = ?").run(ana.id);
  const item = withReward.items.find((i) => i.unitPriceCents === 0)!;
  s.orders.removeItem(o2.id, item.id);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM loyalty_rewards WHERE id = ?").get(reward.id) as any).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM loyalty_stamps WHERE reward_id = ?").get(reward.id) as any).n, 0);
});

// ---------------------------------------------------------------------------
// 12. Cancelamento de conta a pagar
// ---------------------------------------------------------------------------

test("cancelar conta a pagar: só dono/gerente, com motivo; guarda quem/quando/por quê; trilha sem nome do fornecedor", () => {
  const { s } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const caixa = s.users.create({ name: "Caixa", username: "caixa", password: PASSWORD, role: "caixa" }, dono);
  const gerente = s.users.create({ name: "Gerente", username: "gerente", password: PASSWORD, role: "gerente" }, dono);
  const sup = s.suppliers.create({ name: "Fornecedor Teste" });
  const p = s.payables.create({ description: "Farinha", supplierId: sup.id, category: "fornecedor", amountCents: 12000, dueDate: "2099-01-01" });
  assert.throws(() => s.payables.cancel(p.id, { reason: "engano" }, caixa), (e: any) => e.status === 403);
  assert.throws(() => s.payables.cancel(p.id, {} as { reason: string }, gerente), /motivo/);
  assert.throws(() => s.payables.cancel(p.id, { reason: "  " }, gerente), /motivo/);
  assert.throws(() => s.payables.cancel(p.id, { reason: "x".repeat(201) }, gerente), /200/);
  const c = s.payables.cancel(p.id, { reason: "lançada em duplicidade" }, gerente);
  assert.equal(c.status, "cancelada");
  assert.equal(c.canceledBy, gerente.id);
  assert.ok(c.canceledAt);
  assert.equal(c.cancelReason, "lançada em duplicidade");
  const log = s.audit.list({ action: "pagavel.cancelar" }).items[0]!;
  assert.equal(log.entity, "pagavel");
  assert.equal(log.entityId, p.id);
  assert.deepEqual(log.details, { amountCents: 12000, category: "fornecedor", supplierId: sup.id });
  assert.ok(!JSON.stringify(log).includes("Fornecedor Teste"));
  assert.ok(!JSON.stringify(log).includes("duplicidade"));
  assert.throws(() => s.payables.cancel(p.id, { reason: "de novo" }, dono), (e: any) => e.status === 409);
});

test("cancelar conta a pagar pela API: caixa 403; gerente sem motivo 400, com motivo 200", async () => {
  const api = await startApi();
  try {
    const p = api.services.payables.create({ description: "Luz", category: "energia", amountCents: 1000, dueDate: "2099-01-01" });
    assert.equal((await (await api.as("caixa")).post(`/payables/${p.id}/cancel`, { reason: "x" })).status, 403);
    const gerente = await api.as("gerente");
    assert.equal((await gerente.post(`/payables/${p.id}/cancel`, {})).status, 400);
    const ok = await gerente.post(`/payables/${p.id}/cancel`, { reason: "conta errada" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.cancelReason, "conta errada");
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 11. Trilha: quem fez guardado no registro; preços, custos, formas, fidelidade e QR
// ---------------------------------------------------------------------------

test("trilha guarda usuário e nome no registro (renomear depois não muda) e registra preço, receita, custo, forma, fidelidade e QR", async () => {
  const api = await startApi();
  try {
    const dono = await api.as("dono");
    const gerente = await api.as("gerente");
    const ing = api.services.ingredients.create({ name: "Farinha", unit: "kg", costPerUnitCents: 500 });
    const prod = api.services.products.create({ name: "Pão", category: "padaria", priceCents: 1000 });
    const mesa = api.services.tables.create({ number: 9, seats: 2 });

    assert.equal((await gerente.patch(`/products/${prod.id}`, { priceCents: 1200 })).status, 200);
    assert.equal((await gerente.patch(`/products/${prod.id}`, { name: "Pão caseiro" })).status, 200); // sem mudar preço: não registra
    assert.equal((await gerente.put(`/products/${prod.id}/recipe`, { recipe: [{ ingredientId: ing.id, quantity: 0.5 }] })).status, 200);
    assert.equal((await gerente.patch(`/ingredients/${ing.id}`, { costPerUnitCents: 800 })).status, 200);
    assert.equal((await gerente.patch("/payment-methods/cartao_credito", { feePercent: 4, settlementDays: 2 })).status, 200);
    assert.equal((await gerente.patch("/payment-methods/pix", { name: "PIX" })).status, 200); // só o nome: não registra
    assert.equal((await gerente.put("/loyalty/settings", { stampsRequired: 8, rewardProductId: prod.id })).status, 200);
    assert.equal((await dono.post(`/tables/${mesa.id}/qr-code`)).status, 200);

    const gerenteId = api.services.users.list().find((u) => u.username === "gerente")!.id;
    // Renomeia o gerente depois: a trilha mostra o nome da época
    assert.equal((await dono.patch(`/users/${gerenteId}`, { name: "Gerente Novo" })).status, 200);
    const items = api.services.audit.list({ pageSize: 200 }).items;
    const one = (action: string) => {
      const found = items.filter((e) => e.action === action);
      assert.equal(found.length, 1, action);
      return found[0]!;
    };
    const preco = one("produto.preco");
    assert.deepEqual(preco.details, { fromCents: 1000, toCents: 1200 });
    assert.equal(preco.entityId, prod.id);
    assert.equal(preco.username, "gerente");
    assert.equal(preco.userName, "gerente");
    assert.deepEqual(one("produto.receita").details, { costFromCents: 0, costToCents: 250, itemsFrom: 0, itemsTo: 1 });
    assert.deepEqual(one("insumo.custo").details, { fromCents: 500, toCents: 800 });
    assert.deepEqual(one("pagamento.forma").details, { code: "cartao_credito", feeFrom: 3.5, feeTo: 4, daysFrom: 30, daysTo: 2 });
    assert.deepEqual(one("fidelidade.config").details, {
      stampsRequired: { from: 10, to: 8 },
      rewardProductId: { from: null, to: prod.id },
    });
    const qr = one("mesa.qr");
    assert.equal(qr.entityId, mesa.id);
    assert.equal(qr.username, "dono");
    const code = api.services.tables.listQrCodes().find((q) => q.tableId === mesa.id)!.qrToken;
    assert.ok(code.length >= 16);
    assert.ok(!JSON.stringify(items).includes(code)); // o código não vai para a trilha
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 12. Sessão: GET /auth/session e login/setup do navegador
// ---------------------------------------------------------------------------

test("GET /auth/session: 200 com { user: null } sem login (nem com Bearer ruim) e { user } com cookie ou Bearer", async () => {
  const api = await rawApi();
  try {
    api.services.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
    const anon = await fetch(`${api.base}/auth/session`);
    assert.equal(anon.status, 200);
    assert.deepEqual(await anon.json(), { user: null });
    for (const authorization of ["Bearer inventado", "Basic xyz"]) {
      const r = await fetch(`${api.base}/auth/session`, { headers: { authorization } });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { user: null });
    }
    const login = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "dono", password: PASSWORD }),
    });
    const { token } = await login.json();
    const cookie = (login.headers.getSetCookie()[0] ?? "").split(";")[0]!;
    assert.equal((await (await fetch(`${api.base}/auth/session`, { headers: { cookie } })).json()).user.username, "dono");
    const viaBearer = await (await fetch(`${api.base}/auth/session`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(viaBearer.user.username, "dono");
    assert.equal(viaBearer.user.passwordHash, undefined);
  } finally {
    api.close();
  }
});

test("login e setup do navegador exigem X-Requested-With; com o cabeçalho o token não vem no corpo (só no cookie)", async () => {
  const api = await rawApi();
  try {
    const browser = { "content-type": "application/json", origin: "http://localhost:5173", "sec-fetch-site": "same-origin" };
    const body = JSON.stringify({ name: "Dono", username: "dono", password: PASSWORD });
    assert.equal((await fetch(`${api.base}/auth/setup`, { method: "POST", headers: browser, body })).status, 403);
    assert.equal(api.services.users.hasAnyUser(), false);
    const setupRes = await fetch(`${api.base}/auth/setup`, {
      method: "POST",
      headers: { ...browser, "x-requested-with": "massa-de-forno" },
      body,
    });
    assert.equal(setupRes.status, 201);
    const cookie = (setupRes.headers.getSetCookie()[0] ?? "").split(";")[0]!;
    // A tela usa a sessão aberta no setup (sem login de novo)
    assert.equal((await (await fetch(`${api.base}/auth/session`, { headers: { cookie } })).json()).user.username, "dono");

    const creds = JSON.stringify({ username: "dono", password: PASSWORD });
    assert.equal((await fetch(`${api.base}/auth/login`, { method: "POST", headers: browser, body: creds })).status, 403);
    // Só o Sec-Fetch-Site (GET-like de outro site) também conta como navegador
    const fetchSite = { "content-type": "application/json", "sec-fetch-site": "cross-site" };
    assert.equal((await fetch(`${api.base}/auth/login`, { method: "POST", headers: fetchSite, body: creds })).status, 403);
    const fromScreen = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { ...browser, "x-requested-with": "massa-de-forno" },
      body: creds,
    });
    assert.equal(fromScreen.status, 200);
    const screenBody = await fromScreen.json();
    assert.equal(screenBody.token, undefined);
    assert.equal(screenBody.user.username, "dono");
    assert.ok(screenBody.deviceToken);
    assert.match(fromScreen.headers.getSetCookie()[0] ?? "", /^mdf_session=[\w-]{20,};/);
    // Cliente da API (sem Origin/Sec-Fetch-Site e sem o cabeçalho): token no corpo, como antes
    const cli = await fetch(`${api.base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: creds });
    assert.equal(cli.status, 200);
    assert.ok((await cli.json()).token);
  } finally {
    api.close();
  }
});

// ---------------------------------------------------------------------------
// 13. Retenção: falha por cliente, conta de mesa com pedido do cliente, export de comandas
// ---------------------------------------------------------------------------

test("retenção: erro num cliente conta em failed e não para a rodada", () => {
  const { s, db } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const privacy = new PrivacyService(db, { customers: s.customers, audit: s.audit, users: s.users });
  const a = s.customers.create({ name: "Cliente A" });
  const b = s.customers.create({ name: "Cliente B" });
  db.prepare("UPDATE customers SET created_at = ?").run(new Date(Date.now() - 800 * DAY).toISOString());
  const original = s.customers.anonymize.bind(s.customers);
  s.customers.anonymize = ((id: number, ...rest: any[]) => {
    if (id === a.id) throw new Error("falha simulada");
    return (original as any)(id, ...rest);
  }) as typeof s.customers.anonymize;
  const r = privacy.runRetention(dono, { force: true });
  assert.equal(r.failed, 1);
  assert.equal(r.anonymized, 1);
  assert.ok(s.customers.get(b.id).anonymizedAt);
  assert.equal(s.customers.get(a.id).anonymizedAt, null);
  assert.equal(s.audit.list({ action: "retencao.executar" }).items[0]!.details!.failed, 1);
});

test("última compra conta a conta de mesa paga com pedido do cliente; export traz as comandas com o valor pago", () => {
  const { s, db, lasanha, mesa1 } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  const ana = s.customers.create({ name: "Ana Teste" });
  db.prepare("UPDATE customers SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 800 * DAY).toISOString(), ana.id);
  // Pedido de mesa com o cliente no pedido (a conta não é dela)
  const first = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const bill = s.bills.addTab(first.billId!, { label: "Ana", customerId: ana.id });
  const tabId = bill.parts.find((p) => p.label === "Ana")!.tabId!;
  const m = s.orders.create({ type: "mesa", tableId: mesa1.id, customerId: ana.id, tabId, items: [{ productId: lasanha.id }] });
  deliver(s, first.id);
  deliver(s, m.id);
  s.bills.pay(first.billId!, { tabId, payments: [{ method: "pix", amountCents: 5500 }] });
  s.bills.close(first.billId!, { payments: [{ method: "pix", amountCents: 5500 }] });
  assert.equal(s.customers.history(ana.id).purchases, 1);
  assert.ok(s.customers.history(ana.id).lastPurchaseAt);
  const cutoff = new Date(Date.now() - 365 * DAY).toISOString();
  assert.ok(!s.customers.retentionCandidates(cutoff).includes(ana.id));
  const e = s.customers.export(ana.id, dono);
  assert.deepEqual(e.tabs.map((t) => ({ id: t.id, billId: t.billId, paidCents: t.paidCents })), [
    { id: tabId, billId: first.billId!, paidCents: 5500 },
  ]);
});

test("retenção não anonimiza quem está na mesa só pela comanda ou por conta juntada a outra", () => {
  const { s, db, lasanha, mesa1, mesa2 } = setup();
  const mesa3 = s.tables.create({ number: 3, seats: 2 });
  const old = (name: string) => {
    const c = s.customers.create({ name });
    db.prepare("UPDATE customers SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 800 * DAY).toISOString(), c.id);
    return c.id;
  };
  const [ana, beto, caio] = [old("Ana Comanda"), old("Beto Juntado"), old("Caio Parado")];
  const order = (tableId: number) => s.orders.create({ type: "mesa", tableId, items: [{ productId: lasanha.id }] });
  // Ana só na comanda; Beto no nome da conta da mesa 1, juntada à da mesa 2 e depois à da mesa 3.
  const [first, second, third] = [order(mesa1.id), order(mesa2.id), order(mesa3.id)];
  s.bills.addTab(third.billId!, { label: "Ana", customerId: ana });
  s.bills.update(first.billId!, { customerId: beto });
  s.bills.joinTable(second.billId!, { tableId: mesa1.id });
  s.bills.joinTable(third.billId!, { tableId: mesa2.id });
  assert.equal(s.bills.get(first.billId!).status, "unida");

  // Conta final aberta: nem a retenção nem o pedido do cliente anonimizam.
  const cutoff = new Date(Date.now() - 365 * DAY).toISOString();
  for (const id of [ana, beto]) assert.match(s.customers.anonymizeBlocker(id)!, /em andamento/);
  s.privacy.runRetention(null);
  assert.deepEqual([ana, beto, caio].map((id) => !!s.customers.get(id).anonymizedAt), [false, false, true]);

  // Paga: a conta de hoje é a última compra dos dois.
  for (const o of [first, second, third]) deliver(s, o.id);
  const { totals } = s.bills.get(third.billId!);
  s.bills.close(third.billId!, { payments: [{ method: "pix", amountCents: totals.totalCents }] });
  for (const id of [ana, beto]) assert.equal(s.customers.anonymizeBlocker(id), null);
  assert.deepEqual(s.customers.retentionCandidates(cutoff), []);
  // Um ano depois sem voltar, os dois saem.
  assert.deepEqual(s.customers.retentionCandidates(new Date(Date.now() + DAY).toISOString()), [ana, beto]);

  // Cadastro de hoje ligado a uma conta antiga: não sai, por mais velha que seja a conta.
  const duda = s.customers.create({ name: "Duda Nova" }).id;
  db.prepare("INSERT INTO bill_tabs (bill_id, label, customer_id, created_at) VALUES (?, 'Duda', ?, '')").run(third.billId!, duda);
  db.prepare("UPDATE table_bills SET closed_at = ? WHERE id = ?").run(new Date(Date.now() - 500 * DAY).toISOString(), third.billId!);
  assert.deepEqual(s.customers.retentionCandidates(cutoff), [ana, beto]);
});

test("retenção não anonimiza quem mudou de mesa: a conta que ficou vazia hoje conta como visita", () => {
  const { s, db, lasanha, mesa1, mesa2 } = setup();
  const old = (name: string) => {
    const c = s.customers.create({ name });
    db.prepare("UPDATE customers SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 800 * DAY).toISOString(), c.id);
    return c.id;
  };
  const [ana, beto] = [old("Ana Conta"), old("Beto Comanda")];
  const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.bills.update(o.billId!, { customerId: ana });
  s.bills.addTab(o.billId!, { label: "Beto", customerId: beto });
  s.bills.moveOrders(o.billId!, { orderIds: [o.id], toTableId: mesa2.id });
  assert.match(s.customers.anonymizeBlocker(ana)!, /em andamento/); // a conta vazia ainda está aberta
  s.bills.close(o.billId!, {}); // sem nada a cobrar, fecha como cancelada
  assert.equal(s.bills.get(o.billId!).status, "cancelada");
  s.privacy.runRetention(null);
  assert.deepEqual([ana, beto].map((id) => s.customers.get(id).anonymizedAt), [null, null]);
  // O pedido do titular não fica preso: com a conta encerrada, dá para anonimizar.
  assert.equal(s.customers.anonymizeBlocker(ana), null);
});
