import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { startApi } from "./http-helpers.js";
import { addDays, today } from "../src/shared/dates.js";
import { MAX_WAITING_PER_PHONE } from "../src/modules/online/online.service.js";

const cliente = {
  customerName: "Ana Teste",
  customerPhone: "(11) 98888-0000",
  paymentPreference: "pix" as const,
};

test("pedido online: delivery com taxa, cupom e gorjeta espera a equipe e não baixa estoque", () => {
  const { s, lasanha, refrigerante, massa } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  s.online.updateSettings({ deliveryFeeCents: 800, minOrderCents: 3000 }, dono);
  s.online.saveCoupon(null, { code: "bemvindo", kind: "percent", value: 10 }, dono);

  // Orçamento: 2 lasanhas + 1 refri = 107,00; taxa 8,00; 10% = 10,70; gorjeta 5,00
  const items = [{ productId: lasanha.id, quantity: 2 }, { productId: refrigerante.id }];
  const q = s.online.quote({ type: "delivery", items, couponCode: "BEMVINDO", tipCents: 500 });
  assert.deepEqual(
    { ...q },
    {
      subtotalCents: 10700,
      deliveryFeeCents: 800,
      discountCents: 1070,
      tipCents: 500,
      totalCents: 10930,
      minOrderCents: 3000,
      coupon: { code: "BEMVINDO", label: "10% de desconto" },
    },
  );
  // Retirada não tem taxa
  assert.equal(s.online.quote({ type: "retirada", items }).totalCents, 10700);

  // Delivery exige endereço; troco só em dinheiro e para valor acima do total
  assert.throws(() => s.online.create({ ...cliente, type: "delivery", items }), /endereço/);
  assert.throws(
    () => s.online.create({ ...cliente, type: "delivery", address: "Rua A, 10", items, changeForCents: 20000 }),
    /Troco só/,
  );
  assert.throws(
    () =>
      s.online.create({
        ...cliente,
        type: "delivery",
        address: "Rua A, 10",
        items,
        paymentPreference: "dinheiro",
        changeForCents: 5000,
      }),
    /troco precisa/,
  );

  const pedido = s.online.create({
    ...cliente,
    type: "delivery",
    address: "Rua das Flores, 123",
    addressNotes: "apto 4",
    items,
    couponCode: "bemvindo",
    tipCents: 500,
    paymentPreference: "dinheiro",
    changeForCents: 12000,
  });
  assert.match(pedido.trackingCode, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(pedido.status, "aguardando");
  assert.equal(pedido.totalCents, 10930);
  assert.equal(pedido.type, "delivery");
  // A visão do cliente não traz nome, telefone nem endereço
  assert.ok(!("customerPhone" in pedido) && !("deliveryAddress" in pedido) && !("customerName" in pedido));

  // A equipe vê os dados para entregar e cobrar
  const o = s.orders.get(pedido.id);
  assert.equal(o.source, "cliente");
  assert.equal(o.type, "delivery");
  assert.equal(o.customerPhone, "11988880000");
  assert.equal(o.deliveryAddress, "Rua das Flores, 123 - apto 4");
  assert.deepEqual(o.online, { paymentPreference: "dinheiro", changeForCents: 12000, couponCode: "BEMVINDO" });
  assert.equal(o.totals.totalCents, 10930);
  assert.equal(o.totals.tipCents, 500);
  // Estoque só baixa quando a equipe aceita (envia à cozinha)
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 10);
  s.orders.send(pedido.id);
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 9.6);
  assert.equal(s.online.track(pedido.trackingCode).status, "na_cozinha");

  // Cupom conta o uso; recusado não conta
  assert.equal(s.online.listCoupons()[0]!.uses, 1);
  assert.throws(() => s.online.track("codigo-que-nao-existe-123"), /não encontrado/);
});

test("pedido online: mínimo, pausa, cupom inválido/esgotado/vencido e limite por telefone", () => {
  const { s, lasanha, refrigerante } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  s.online.updateSettings({ minOrderCents: 3000 }, dono);
  const refri = [{ productId: refrigerante.id }];
  const lasanhaItem = [{ productId: lasanha.id }];
  assert.throws(() => s.online.quote({ type: "retirada", items: refri }), /mínimo é de R\$\s30,00/);

  s.online.saveCoupon(null, { code: "UMAVEZ", kind: "fixed", value: 1000, maxUses: 1 }, dono);
  s.online.saveCoupon(null, { code: "VELHO", kind: "fixed", value: 1000, validUntil: addDays(today(), -1) }, dono);
  s.online.saveCoupon(null, { code: "GRANDE", kind: "percent", value: 5, minOrderCents: 10000 }, dono);
  assert.throws(() => s.online.quote({ type: "retirada", items: lasanhaItem, couponCode: "NADA" }), /inválido ou expirado/);
  assert.throws(() => s.online.quote({ type: "retirada", items: lasanhaItem, couponCode: "VELHO" }), /inválido ou expirado/);
  assert.throws(() => s.online.quote({ type: "retirada", items: lasanhaItem, couponCode: "GRANDE" }), /a partir de R\$\s100,00/);
  assert.throws(() => s.online.saveCoupon(null, { code: "umavez", kind: "fixed", value: 1 }, dono), /Já existe/);
  assert.throws(() => s.online.saveCoupon(null, { code: "X1", kind: "percent", value: 10 }, dono), /3 a 30/);
  assert.throws(() => s.online.saveCoupon(null, { code: "MUITO", kind: "percent", value: 150 }, dono), /1 a 100/);

  const primeiro = s.online.create({ ...cliente, type: "retirada", items: lasanhaItem, couponCode: "umavez" });
  assert.equal(primeiro.discountCents, 1000);
  assert.throws(() => s.online.create({ ...cliente, type: "retirada", items: lasanhaItem, couponCode: "UMAVEZ" }), /inválido/);
  // Recusado: o uso volta
  s.orders.rejectCustomerOrder(primeiro.id, { reason: "Trote" });
  assert.equal(s.online.track(primeiro.trackingCode).status, "recusado");

  // Limite de pedidos esperando com o mesmo telefone
  for (let i = 0; i < MAX_WAITING_PER_PHONE; i++) {
    s.online.create({ ...cliente, type: "retirada", items: lasanhaItem, couponCode: i === 0 ? "UMAVEZ" : undefined });
  }
  assert.throws(() => s.online.create({ ...cliente, type: "retirada", items: lasanhaItem }), /já tem pedidos esperando/);

  // Pausado: nada entra; só retirada desligada também barra
  s.online.updateSettings({ pickupEnabled: false }, dono);
  assert.throws(() => s.online.quote({ type: "retirada", items: lasanhaItem }), /retirada está pausada/);
  s.online.updateSettings({ active: false }, dono);
  assert.throws(() => s.online.quote({ type: "delivery", items: lasanhaItem }), /pausados/);

  // Trilha da configuração e dos cupons
  const actions = s.audit.list({}).items.map((e) => e.action);
  assert.ok(actions.includes("pedido_online.config") && actions.includes("cupom.salvar"));
});

test("pedido online: pago na retirada vira venda com a gorjeta; retenção apaga os dados pessoais", async () => {
  const { s, lasanha, db } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  const p = s.online.create({ ...cliente, type: "retirada", items: [{ productId: lasanha.id }], tipCents: 300 });
  s.orders.send(p.id);
  s.orders.advance(p.id);
  s.orders.advance(p.id);
  s.orders.advance(p.id);
  const closed = s.orders.close(p.id, { payments: [{ method: "pix", amountCents: 5300 }] });
  assert.equal(closed.order.status, "fechado");
  assert.equal(s.online.track(p.trackingCode).status, "fechado");

  // Gorjeta fica fora do faturamento (é da equipe) e aparece à parte
  const sales = (await s.reports.summary()).sales;
  assert.equal(sales.revenueCents, 5000);
  assert.equal(sales.tipsCents, 300);

  // Pedido falso nunca recusado, com observação no item e motivo de cancelamento de item
  const falso = s.online.create({
    ...cliente,
    customerName: "Bia Falsa",
    type: "retirada",
    items: [{ productId: lasanha.id, quantity: 2, notes: "sem cebola, ligar 11 97777-0000" }],
  });
  s.orders.send(falso.id);
  const item = s.orders.get(falso.id).items[0]!;
  s.orders.cancelItem(falso.id, item.id, { reason: "Bia ligou e desistiu" });

  // Pago no fiado (só com o nome): enquanto deve, o nome fica
  const fiado = s.online.create({
    ...cliente,
    customerName: "Caio Fiado",
    customerPhone: "11 94444-0000",
    type: "delivery",
    address: "Rua do Fiado, 1",
    items: [{ productId: lasanha.id, notes: "alergia a camarão" }],
  });
  s.orders.send(fiado.id);
  s.orders.close(fiado.id, { payments: [{ method: "fiado", amountCents: s.orders.get(fiado.id).totals.totalCents }] });
  // Com fiado em aberto não dá para deixar de exigir cliente na forma (a retenção apagaria o nome)
  assert.throws(() => s.paymentMethods.update("fiado", { requiresCustomer: false }, dono), /contas em aberto/);

  // 91 dias depois: nome, telefone, endereço, código, observações e motivos somem; a venda fica
  s.privacy.runRetention(dono, { force: true }, Date.now() + 91 * 86_400_000);
  const row = db.prepare("SELECT customer_name, customer_phone, tracking_code, status FROM orders WHERE id = ?").get(p.id) as Record<string, unknown>;
  assert.deepEqual({ ...row }, { customer_name: null, customer_phone: null, tracking_code: null, status: "fechado" });
  assert.equal(s.orders.get(p.id).totals.totalCents, 5300);
  const rec = db.prepare("SELECT customer_name FROM receivables WHERE order_id = ?").all(p.id) as { customer_name: string | null }[];
  assert.ok(rec.length > 0 && rec.every((r) => r.customer_name === null), "nome sai da conta a receber");
  const f = db.prepare("SELECT customer_name, customer_phone FROM orders WHERE id = ?").get(falso.id) as Record<string, unknown>;
  assert.deepEqual({ ...f }, { customer_name: null, customer_phone: null });
  const fi = db.prepare("SELECT notes, cancel_reason FROM order_items WHERE order_id = ?").get(falso.id) as Record<string, unknown>;
  assert.deepEqual({ ...fi }, { notes: null, cancel_reason: "(removido)" });
  const devendo = db
    .prepare("SELECT customer_name, customer_phone, delivery_address, tracking_code FROM orders WHERE id = ?")
    .get(fiado.id) as Record<string, unknown>;
  // Fiado em aberto: só nome e telefone de quem deve ficam; endereço, link e observações saem
  assert.deepEqual({ ...devendo }, { customer_name: "Caio Fiado", customer_phone: "11944440000", delivery_address: null, tracking_code: null });
  const notaFiado = db.prepare("SELECT notes FROM order_items WHERE order_id = ?").get(fiado.id) as { notes: string | null };
  assert.equal(notaFiado.notes, null);
  const recFiado = db.prepare("SELECT customer_name FROM receivables WHERE order_id = ?").get(fiado.id) as { customer_name: string | null };
  assert.equal(recFiado.customer_name, "Caio Fiado");
  // Rodar de novo não limpa nada de novo
  const again = s.privacy.runRetention(dono, { force: true }, Date.now() + 92 * 86_400_000);
  assert.equal(again.onlineOrdersCleared, 0);
});

test("pedido online: desconto do cupom acompanha os itens e não come a gorjeta", () => {
  const { s, lasanha, refrigerante } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  s.online.saveCoupon(null, { code: "FIXO20", kind: "fixed", value: 2000, minOrderCents: 5000 }, dono);
  s.online.saveCoupon(null, { code: "DEZ", kind: "percent", value: 10 }, dono);

  // Fixo com mínimo: a equipe tira a lasanha -> abaixo do mínimo, o desconto fica 0 (o cupom fica)
  const a = s.online.create({
    ...cliente,
    type: "retirada",
    items: [{ productId: lasanha.id }, { productId: refrigerante.id }],
    couponCode: "FIXO20",
    tipCents: 1500,
  });
  assert.equal(a.discountCents, 2000);
  s.orders.send(a.id);
  const lasanhaItem = s.orders.get(a.id).items.find((i) => i.productId === lasanha.id)!;
  // Mudar o cupom depois não mexe no pedido já feito
  s.online.saveCoupon(s.online.listCoupons().find((c) => c.code === "FIXO20")!.id, { code: "FIXO20", kind: "fixed", value: 500, minOrderCents: 5000 }, dono);
  const semLasanha = s.orders.cancelItem(a.id, lasanhaItem.id, { reason: "Acabou" });
  assert.equal(semLasanha.totals.discountCents, 0);
  assert.equal(semLasanha.online?.couponCode, "FIXO20", "o cupom continua no pedido");
  assert.equal(semLasanha.totals.totalCents, 700 + 1500);
  // Troca por outro prato: volta acima do mínimo e o desconto prometido (R$ 20) volta
  const trocado = s.orders.addItem(a.id, { productId: lasanha.id });
  assert.equal(trocado.totals.discountCents, 2000);
  // Aceitar/avançar não recalcula nada
  assert.equal(s.orders.send(a.id).order.totals.discountCents, 2000);
  const trilha = s.audit.list({}).items.filter((e) => e.action === "desconto.pedido" && e.entityId === a.id);
  assert.equal(trilha.length, 2, "cada mudança automática do desconto fica na trilha");

  // Cupom de uso único fica reservado ao pedido mesmo abaixo do mínimo (senão seria usado 2x)
  s.online.saveCoupon(null, { code: "SO1", kind: "fixed", value: 1000, minOrderCents: 5000, maxUses: 1 }, dono);
  const r1 = s.online.create({ ...cliente, customerPhone: "11 93333-0000", type: "retirada", items: [{ productId: lasanha.id }, { productId: refrigerante.id }], couponCode: "SO1" });
  const l1 = s.orders.get(r1.id).items.find((i) => i.productId === lasanha.id)!;
  assert.equal(s.orders.removeItem(r1.id, l1.id).totals.discountCents, 0);
  assert.throws(
    () => s.online.create({ ...cliente, customerPhone: "11 92222-0000", type: "retirada", items: [{ productId: lasanha.id }], couponCode: "SO1" }),
    /inválido ou expirado/,
  );

  // Percentual: pôr item aumenta o desconto
  const b = s.online.create({ ...cliente, customerPhone: "11 96666-0000", type: "retirada", items: [{ productId: lasanha.id }], couponCode: "DEZ" });
  assert.equal(b.discountCents, 500);
  const mais = s.orders.addItem(b.id, { productId: lasanha.id });
  assert.equal(mais.totals.discountCents, 1000);

  // Mandar o mesmo desconto (ex.: fechamento sem mexer) não tira o cupom
  assert.equal(s.orders.update(b.id, { discountCents: 1000 }, dono).online?.couponCode, "DEZ");
  // Desconto à mão da gestão substitui o cupom e não é sobrescrito depois
  const manual = s.orders.update(b.id, { discountCents: 300 }, dono);
  assert.equal(manual.online?.couponCode, null);
  assert.equal(s.orders.addItem(b.id, { productId: refrigerante.id }).totals.discountCents, 300);

  // Fechar: desconto maior que itens + taxas é recusado mesmo com gorjeta cobrindo
  const c = s.online.create({ ...cliente, customerPhone: "11 95555-0000", type: "retirada", items: [{ productId: refrigerante.id }, { productId: lasanha.id }], tipCents: 2000 });
  s.orders.send(c.id);
  assert.throws(
    () => s.orders.close(c.id, { discountCents: 6000, payments: [{ method: "pix", amountCents: 1700 }] }, dono.id),
    /Desconto maior/,
  );
});

test("API HTTP: pedido online sem login, limites e gestão só para dono/gerente", async () => {
  const api = await startApi();
  try {
    const s = api.services;
    const lasanha = s.products.create({ name: "Lasanha", category: "massas", priceCents: 4500 });
    const dono = await api.as("dono");
    const garcom = await api.as("garcom");
    assert.equal((await garcom.put("/online/settings", { deliveryFeeCents: 500 })).status, 403);
    assert.equal((await garcom.post("/online/coupons", { code: "ABC", kind: "fixed", value: 100 })).status, 403);
    assert.equal((await dono.put("/online/settings", { deliveryFeeCents: 500 })).status, 200);
    assert.equal((await dono.post("/online/coupons", { code: "ABC10", kind: "fixed", value: 1000 })).status, 201);

    const info = await api.call("GET", "/public/online");
    assert.equal(info.status, 200);
    assert.equal(info.body.deliveryFeeCents, 500);
    const q = await api.call("POST", "/public/online/quote", { type: "delivery", items: [{ productId: lasanha.id }], couponCode: "abc10" });
    assert.equal(q.body.totalCents, 4000);

    const res = await api.call("POST", "/public/online/orders", {
      ...cliente,
      type: "delivery",
      address: "Rua A, 10",
      items: [{ productId: lasanha.id }],
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const track = await api.call("GET", `/public/online/orders/${res.body.trackingCode}`);
    assert.equal(track.status, 200);
    assert.equal(track.body.status, "aguardando");
    assert.equal((await api.call("GET", "/public/online/orders/curto")).status, 404);

    // Cupom errado várias vezes: o aparelho leva 429 com cupom (sem cupom ainda pede)
    for (let i = 0; i < 10; i++) {
      await api.call("POST", "/public/online/quote", { type: "retirada", items: [{ productId: lasanha.id }], couponCode: `CHUTE${i}` });
    }
    const blocked = await api.call("POST", "/public/online/quote", { type: "retirada", items: [{ productId: lasanha.id }], couponCode: "ABC10" });
    assert.equal(blocked.status, 429);
    const semCupom = await api.call("POST", "/public/online/quote", { type: "retirada", items: [{ productId: lasanha.id }] });
    assert.equal(semCupom.status, 200);

    // Muitos pedidos do mesmo aparelho em 10 minutos
    let last = 0;
    for (let i = 0; i < 5; i++) {
      last = (
        await api.call("POST", "/public/online/orders", {
          ...cliente,
          customerPhone: `1197777000${i}`,
          type: "retirada",
          items: [{ productId: lasanha.id }],
        })
      ).status;
    }
    assert.equal(last, 429);
  } finally {
    api.close();
  }
});

test("retenção do pedido do site: Pix + fiado guarda o nome só na dívida, até ser quitada", () => {
  const { s, lasanha, db } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  const p = s.online.create({ ...cliente, customerName: "Duda Misto", type: "retirada", items: [{ productId: lasanha.id }] });
  s.orders.send(p.id);
  const total = s.orders.get(p.id).totals.totalCents;
  s.orders.close(p.id, {
    payments: [
      { method: "pix", amountCents: 1000 },
      { method: "fiado", amountCents: total - 1000 },
    ],
  });
  const recs = () =>
    db.prepare("SELECT r.id, r.payment_method AS m, r.customer_name AS name FROM receivables r WHERE order_id = ? ORDER BY r.id").all(p.id) as {
      id: number;
      m: string;
      name: string | null;
    }[];
  const at = Date.now() + 91 * 86_400_000;
  assert.equal(s.privacy.runRetention(dono, { force: true }, at).onlineOrdersCleared, 1);
  assert.deepEqual(
    recs().map((r) => [r.m, r.name]),
    [
      ["pix", null],
      ["fiado", "Duda Misto"],
    ],
  );
  assert.equal((db.prepare("SELECT customer_name FROM orders WHERE id = ?").get(p.id) as { customer_name: string }).customer_name, "Duda Misto");
  // Segunda rodada: nada novo
  assert.equal(s.privacy.runRetention(dono, { force: true }, at + 86_400_000).onlineOrdersCleared, 0);

  // Perdoou o fiado (com motivo): a próxima rodada tira o nome de tudo e o motivo vira "(removido)"
  const fiado = recs().find((r) => r.m === "fiado")!;
  s.receivables.cancel(fiado.id, { reason: "Duda mudou de cidade" }, dono);
  assert.equal(s.privacy.runRetention(dono, { force: true }, at + 2 * 86_400_000).onlineOrdersCleared, 1);
  assert.ok(recs().every((r) => r.name === null));
  const motivo = db.prepare("SELECT cancel_reason FROM receivables WHERE id = ?").get(fiado.id) as { cancel_reason: string };
  assert.equal(motivo.cancel_reason, "(removido)");
  assert.equal((db.prepare("SELECT customer_name FROM orders WHERE id = ?").get(p.id) as { customer_name: string | null }).customer_name, null);
});

test("pedido do site sem resposta em 2 h é recusado sozinho; o aceito fica", () => {
  const { s, lasanha, db } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  s.online.saveCoupon(null, { code: "UMA", kind: "fixed", value: 500, maxUses: 1 }, dono);
  const parado = s.online.create({ ...cliente, type: "retirada", items: [{ productId: lasanha.id }], couponCode: "UMA" });
  const aceito = s.online.create({ ...cliente, customerPhone: "11 95555-0000", type: "retirada", items: [{ productId: lasanha.id }] });
  s.orders.send(aceito.id);
  const now = Date.now();
  // Antes das 2 h: nada
  assert.equal(s.online.expireStale(now + 60 * 60 * 1000), 0);
  assert.equal(s.online.expireStale(now + 2 * 60 * 60 * 1000 + 60_000), 1);
  assert.equal(s.online.track(parado.trackingCode).status, "recusado");
  assert.equal(s.orders.get(parado.id).cancelReason, "Recusado automaticamente: a loja não confirmou em 2 horas");
  assert.equal(s.online.track(aceito.trackingCode).status, "na_cozinha");
  // Trilha: cancelamento sem usuário
  const log = db.prepare("SELECT user_id FROM audit_log WHERE action = 'pedido.cancelar' AND entity_id = ?").get(parado.id) as { user_id: number | null };
  assert.equal(log.user_id, null);
  // O cupom de uso único ficou livre de novo
  const outro = s.online.create({ ...cliente, customerPhone: "11 96666-0000", type: "retirada", items: [{ productId: lasanha.id }], couponCode: "UMA" });
  assert.ok(outro.discountCents > 0);
  // Aceito e depois trocado (item enviado cancelado + novo pendente): a loja aceitou, não sai
  const item = s.orders.get(aceito.id).items[0]!;
  s.orders.addItem(aceito.id, { productId: lasanha.id });
  s.orders.cancelItem(aceito.id, item.id, { reason: "cliente trocou o prato" });
  assert.equal(s.online.track(aceito.trackingCode).status, "na_cozinha"); // aceito: o prato novo segue como qualquer pedido
  // Passadas as 2 h: só o "outro" (nunca aceito) sai; o aceito e trocado fica
  assert.equal(s.online.expireStale(now + 2 * 60 * 60 * 1000 + 120_000), 1);
  assert.equal(s.online.track(outro.trackingCode).status, "recusado");
  assert.notEqual(s.orders.get(aceito.id).status, "cancelado");
  // Rodar de novo não mexe em nada
  assert.equal(s.online.expireStale(now + 3 * 60 * 60 * 1000), 0);
});

test("recusa automática: só o site (delivery também), trilha marcada; aceito e trocado conta como aceito em tudo", () => {
  const { s, lasanha, refrigerante, db } = setup();
  s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  const now = Date.now();
  const later = now + 2 * 60 * 60 * 1000 + 60_000;

  // Pedido do QR da mesa parado: não é do site, não vence
  const mesa = s.tables.create({ number: 9, seats: 2 });
  const qr = s.orders.createFromCustomer(mesa.id, { items: [{ productId: lasanha.id }] });
  // Delivery parado: vence, trilha com rejectedSite + automatic
  const dlv = s.online.create({ ...cliente, customerPhone: "11 94444-1111", type: "delivery", address: "Rua A, 1", items: [{ productId: lasanha.id }] });
  assert.equal(s.online.expireStale(later), 1);
  assert.equal(s.orders.get(qr.id).status, "aberto");
  assert.equal(s.orders.get(dlv.id).status, "cancelado");
  const det = db.prepare("SELECT user_id, details FROM audit_log WHERE action = 'pedido.cancelar' AND entity_id = ?").get(dlv.id) as { user_id: number | null; details: string };
  assert.equal(det.user_id, null);
  assert.deepEqual(JSON.parse(det.details), { previousStatus: "aberto", rejectedSite: true, automatic: true });

  // Aceito e trocado: cliente vê "na cozinha", não conta no limite por telefone, não dá para recusar
  const phone = "11 97777-2222";
  const a = s.online.create({ ...cliente, customerPhone: phone, type: "retirada", items: [{ productId: lasanha.id }] });
  s.orders.send(a.id);
  const first = s.orders.get(a.id).items[0]!;
  s.orders.addItem(a.id, { productId: refrigerante.id });
  s.orders.cancelItem(a.id, first.id, { reason: "trocou" });
  assert.equal(s.online.track(a.trackingCode).status, "na_cozinha");
  assert.throws(() => s.orders.rejectCustomerOrder(a.id, { reason: "x" }), /já foi enviado/);
  // Limite de 2 esperando por telefone: o aceito não conta, então cabem mais 2
  s.online.create({ ...cliente, customerPhone: phone, type: "retirada", items: [{ productId: lasanha.id }] });
  s.online.create({ ...cliente, customerPhone: phone, type: "retirada", items: [{ productId: lasanha.id }] });
  assert.throws(() => s.online.create({ ...cliente, customerPhone: phone, type: "retirada", items: [{ productId: lasanha.id }] }), /esperando a confirmação/);
});

test("retenção: pedido do site recusado sem nunca ser aceito sai em 30 dias; o aceito e cancelado, em 90", () => {
  const { s, lasanha, db } = setup();
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha-de-teste-123" });
  const recusado = s.online.create({ ...cliente, customerPhone: "11 91111-2222", type: "delivery", address: "Rua B, 2", items: [{ productId: lasanha.id }] });
  s.orders.rejectCustomerOrder(recusado.id, { reason: "Fora da área de entrega" }, dono.id);
  const aceito = s.online.create({ ...cliente, customerPhone: "11 93333-4444", type: "delivery", address: "Rua C, 3", items: [{ productId: lasanha.id }] });
  s.orders.send(aceito.id);
  s.orders.cancel(aceito.id, { reason: "cliente desistiu" }, dono.id);
  // Nunca aceitos por outros caminhos: recusa automática e itens cancelados um a um
  const parado = s.online.create({ ...cliente, customerPhone: "11 95555-6666", type: "retirada", items: [{ productId: lasanha.id }] });
  assert.equal(s.online.expireStale(Date.now() + 2 * 60 * 60 * 1000 + 60_000), 1);
  const umAUm = s.online.create({ ...cliente, customerPhone: "11 97777-8888", type: "retirada", items: [{ productId: lasanha.id }] });
  s.orders.cancelItem(umAUm.id, s.orders.get(umAUm.id).items[0]!.id, { reason: "sem massa" });
  assert.equal(s.orders.get(umAUm.id).status, "cancelado");
  // Vendas: paga em Pix e com fiado em aberto. Nunca podem cair no prazo menor
  const vender = (customerPhone: string, method: "pix" | "fiado") => {
    const v = s.online.create({ ...cliente, customerPhone, type: "retirada", items: [{ productId: lasanha.id }] });
    s.orders.send(v.id);
    s.orders.close(v.id, { payments: [{ method, amountCents: s.orders.get(v.id).totals.totalCents }] });
    return v.id;
  };
  const pago = vender("11 91212-1212", "pix");
  const fiado = vender("11 93434-3434", "fiado");
  const phone = (id: number) => (db.prepare("SELECT customer_phone FROM orders WHERE id = ?").get(id) as { customer_phone: string | null }).customer_phone;
  const now = Date.now();

  assert.equal(s.privacy.runRetention(dono, { force: true }, now + 29 * 86_400_000).onlineOrdersCleared, 0);
  assert.equal(s.privacy.runRetention(dono, { force: true }, now + 31 * 86_400_000).onlineOrdersCleared, 3);
  for (const id of [recusado.id, parado.id, umAUm.id]) assert.equal(phone(id), null);
  assert.equal(phone(pago), "11912121212");
  assert.equal(phone(fiado), "11934343434");
  const r = db.prepare("SELECT delivery_address, tracking_code, cancel_reason FROM orders WHERE id = ?").get(recusado.id) as Record<string, string | null>;
  assert.deepEqual({ ...r }, { delivery_address: null, tracking_code: null, cancel_reason: "(removido)" });
  assert.equal(phone(aceito.id), "11933334444"); // foi à cozinha: prazo normal
  assert.equal(s.privacy.runRetention(dono, { force: true }, now + 91 * 86_400_000).onlineOrdersCleared, 3);
  assert.equal(phone(aceito.id), null);
  assert.equal(phone(pago), null);
  assert.equal(phone(fiado), "11934343434"); // quem deve: nome e telefone ficam até acertar
});
