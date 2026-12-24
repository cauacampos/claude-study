import { test } from "node:test";
import assert from "node:assert/strict";
import { startApi } from "./http-helpers.js";

async function setupMenu() {
  const api = await startApi();
  const s = api.services;
  const refri = s.products.create({ name: "Refri", category: "bebidas", priceCents: 700 });
  const lasanha = s.products.create({ name: "Lasanha", category: "massas", priceCents: 4500 });
  const combo = s.products.create({
    name: "Combo",
    category: "combos",
    kind: "combo",
    priceCents: 5000,
    comboGroups: [
      { name: "Prato", options: [{ productId: lasanha.id }] },
      { name: "Bebida", options: [{ productId: refri.id }] },
    ],
  });
  const mesa1 = s.tables.create({ number: 1, seats: 4 });
  const mesa2 = s.tables.create({ number: 2, seats: 2 });
  const dono = await api.as("dono");
  const codes = (await dono.get("/tables/qr-codes")).body as { tableId: number; qrToken: string }[];
  const token = (id: number) => codes.find((c) => c.tableId === id)!.qrToken;
  return { api, s, refri, lasanha, combo, mesa1, mesa2, dono, t1: token(mesa1.id), t2: token(mesa2.id) };
}

test("QR da mesa: cliente pede sem login, pedido espera o garçom e não baixa estoque", async () => {
  const { api, s, refri, combo, mesa1, t1 } = await setupMenu();
  try {
    assert.equal((await api.call("GET", "/public/tables/codigo-que-nao-existe")).status, 404);
    const info = await api.call("GET", `/public/tables/${t1}`);
    assert.deepEqual(info.body, { number: 1 });

    const [prato, bebida] = combo.comboGroups;
    const res = await api.call("POST", `/public/tables/${t1}/orders`, {
      customerName: "Ana",
      items: [
        { productId: refri.id, quantity: 2, notes: "com gelo" },
        { productId: combo.id, choices: [{ groupId: prato!.id, productId: prato!.options[0]!.productId }, { groupId: bebida!.id, productId: refri.id }] },
      ],
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, "aguardando");
    assert.equal(res.body.totalCents, 2 * 700 + 5000);
    assert.deepEqual(res.body.items[1].choices, ["Lasanha", "Refri"]);
    assert.equal(res.body.createdBy, undefined); // nada da equipe na resposta

    // entrou na conta da mesa, marcado como do cliente, sem ir para a cozinha
    const order = s.orders.get(res.body.id);
    assert.equal(order.source, "cliente");
    assert.ok(order.items.every((i) => i.status === "pendente" && !i.stockConsumed));
    assert.equal(s.tables.get(mesa1.id).status, "ocupada");

    // garçom confirma: vai para a cozinha
    const garcom = await api.as("garcom");
    assert.equal((await garcom.post(`/orders/${res.body.id}/send`)).status, 200);
    const seen = await api.call("GET", `/public/tables/${t1}/orders?ids=${res.body.id}`);
    assert.equal(seen.body[0].status, "na_cozinha");

    // já enviado: o garçom não recusa mais
    assert.equal((await garcom.post(`/orders/${res.body.id}/reject`, { reason: "x" })).status, 409);
  } finally {
    api.close();
  }
});

test("QR da mesa: recusar libera a mesa vazia; limite de pedidos esperando; nada de outra mesa", async () => {
  const { api, s, refri, mesa1, t1, t2 } = await setupMenu();
  try {
    const garcom = await api.as("garcom");
    const pedir = () => api.call("POST", `/public/tables/${t1}/orders`, { items: [{ productId: refri.id }] });
    const a = await pedir();
    const b = await pedir();
    const c = await pedir();
    assert.equal(c.status, 201);
    const d = await pedir();
    assert.equal(d.status, 429);
    assert.match(d.body.error, /esperando o garçom/);

    // a mesa 2 não vê os pedidos da mesa 1
    assert.deepEqual((await api.call("GET", `/public/tables/${t2}/orders?ids=${a.body.id}`)).body, []);

    // recusar: só pedidos do QR, com motivo
    assert.equal((await garcom.post(`/orders/${a.body.id}/reject`, {})).status, 400);
    for (const o of [a, b, c]) {
      const r = await garcom.post(`/orders/${o.body.id}/reject`, { reason: "Ninguém na mesa" });
      assert.equal(r.status, 200);
    }
    const seen = await api.call("GET", `/public/tables/${t1}/orders?ids=${a.body.id},${b.body.id}`);
    assert.deepEqual(seen.body.map((o: { status: string }) => o.status), ["recusado", "recusado"]);
    // conta sem nenhum pedido válido: cancelada e mesa livre de novo
    assert.equal(s.tables.get(mesa1.id).status, "livre");
    assert.equal(s.tables.get(mesa1.id).openBillId, null);

    // pedido da equipe não é "recusado"
    const staff = await garcom.post("/orders", { type: "mesa", tableId: mesa1.id, items: [{ productId: refri.id }] });
    assert.equal((await garcom.post(`/orders/${staff.body.id}/reject`, { reason: "x" })).status, 409);

    // limites do pedido
    const big = await api.call("POST", `/public/tables/${t1}/orders`, {
      items: [{ productId: refri.id, quantity: 20 }, { productId: refri.id, quantity: 11 }],
    });
    assert.equal(big.status, 400);
    assert.equal((await api.call("POST", `/public/tables/${t1}/orders`, { items: [] })).status, 400);
  } finally {
    api.close();
  }
});

test("QR codes: só dono/gerente veem; trocar o código invalida o antigo; mesa inativa não recebe", async () => {
  const { api, s, refri, mesa2, dono, t2 } = await setupMenu();
  try {
    assert.equal((await (await api.as("garcom")).get("/tables/qr-codes")).status, 403);
    assert.equal((await api.call("GET", "/tables/qr-codes")).status, 401);
    // o código não aparece na lista comum de mesas
    assert.equal((await dono.get("/tables")).body[0].qrToken, undefined);

    const novo = await dono.post(`/tables/${mesa2.id}/qr-code`);
    assert.notEqual(novo.body.qrToken, t2);
    assert.equal((await api.call("GET", `/public/tables/${t2}`)).status, 404);
    assert.equal((await api.call("GET", `/public/tables/${novo.body.qrToken}`)).status, 200);

    s.tables.setStatus(mesa2.id, { status: "inativa" });
    const r = await api.call("POST", `/public/tables/${novo.body.qrToken}/orders`, { items: [{ productId: refri.id }] });
    assert.equal(r.status, 404);
  } finally {
    api.close();
  }
});

test("QR da mesa: conta aberta pelo garçom não some ao recusar; reserva; pedidos de visitas antigas", async () => {
  const { api, s, refri, mesa1, mesa2, t1, t2 } = await setupMenu();
  try {
    const garcom = await api.as("garcom");
    // garçom abriu a conta (gente sentada): recusar o pedido do QR não cancela a conta
    assert.equal((await garcom.post(`/tables/${mesa1.id}/open`, { customerName: "Família" })).status, 201);
    const a = await api.call("POST", `/public/tables/${t1}/orders`, { items: [{ productId: refri.id }] });
    assert.equal((await garcom.post(`/orders/${a.body.id}/reject`, { reason: "repetido" })).status, 200);
    assert.equal(s.tables.get(mesa1.id).status, "ocupada");
    assert.ok(s.tables.get(mesa1.id).openBillId);

    // pedido do QR não pula a confirmação pelo atalho "avançar"
    const b = await api.call("POST", `/public/tables/${t1}/orders`, { items: [{ productId: refri.id }] });
    const cozinha = await api.as("cozinha");
    assert.equal((await cozinha.post(`/orders/${b.body.id}/advance`)).status, 409);

    // mesa reservada sem conta: o QR não abre a conta
    s.tables.setStatus(mesa2.id, { status: "reservada" });
    const r = await api.call("POST", `/public/tables/${t2}/orders`, { items: [{ productId: refri.id }] });
    assert.equal(r.status, 409);
    assert.equal(s.tables.get(mesa2.id).status, "reservada");

    // conta paga: os pedidos dessa visita não aparecem mais para quem tem o código
    await garcom.post(`/orders/${b.body.id}/send`);
    for (let i = 0; i < 3; i++) s.orders.advance(b.body.id);
    const billId = s.tables.get(mesa1.id).openBillId!;
    s.bills.close(billId, { payments: [{ method: "pix", amountCents: s.bills.get(billId).totals.remainingCents }] });
    const seen = await api.call("GET", `/public/tables/${t1}/orders?ids=${b.body.id}`);
    assert.deepEqual(seen.body, []);

    // escolha de combo com observação enorme é recusada
    const huge = await api.call("POST", `/public/tables/${t1}/orders`, {
      items: [{ productId: refri.id, choices: [{ groupId: 1, productId: refri.id, notes: "x".repeat(500) }] }],
    });
    assert.equal(huge.status, 400);
  } finally {
    api.close();
  }
});

test("QR da mesa: conta mexida pela equipe fica; recusado de conta paga some; código malformado = 404", async () => {
  const { api, s, refri, mesa1, t1 } = await setupMenu();
  try {
    const garcom = await api.as("garcom");
    for (const path of ["/public/tables/curto", "/public/tables/" + "a".repeat(70), "/public/tables/abc%20defgh12"]) {
      assert.equal((await api.call("GET", path)).status, 404, path);
    }
    // QR abriu a conta, mas o garçom mudou a taxa de serviço: recusar não cancela
    const a = await api.call("POST", `/public/tables/${t1}/orders`, { items: [{ productId: refri.id }] });
    const billId = s.tables.get(mesa1.id).openBillId!;
    s.bills.update(billId, { serviceFeePercent: 0 });
    await garcom.post(`/orders/${a.body.id}/reject`, { reason: "teste" });
    assert.equal(s.bills.get(billId).status, "aberta");
    assert.equal(s.tables.get(mesa1.id).status, "ocupada");
    // conta continuou aberta e foi paga: o recusado não aparece para quem tem o código
    const b = await api.call("POST", `/public/tables/${t1}/orders`, { items: [{ productId: refri.id }] });
    await garcom.post(`/orders/${b.body.id}/send`);
    for (let i = 0; i < 3; i++) s.orders.advance(b.body.id);
    s.bills.close(billId, { payments: [{ method: "pix", amountCents: s.bills.get(billId).totals.remainingCents }] });
    const seen = await api.call("GET", `/public/tables/${t1}/orders?ids=${a.body.id},${b.body.id}`);
    assert.deepEqual(seen.body, []);
  } finally {
    api.close();
  }
});

test("QR da mesa: aceito e trocado conta como aceito (não recusa, cliente vê na cozinha, avançar envia)", async () => {
  const { api, s, refri, lasanha, mesa1 } = await setupMenu();
  try {
    // Recusa normal: trilha marca pedido do QR
    const r = s.orders.createFromCustomer(mesa1.id, { items: [{ productId: refri.id }] });
    s.orders.rejectCustomerOrder(r.id, { reason: "Pedido repetido" }, null);
    const log = api.db.prepare("SELECT details FROM audit_log WHERE action = 'pedido.cancelar' AND entity_id = ?").get(r.id) as { details: string };
    assert.deepEqual(JSON.parse(log.details), { previousStatus: "aberto", rejectedQr: true });

    // Aceito, depois trocado: prato novo pendente, o enviado cancelado
    const p = s.orders.createFromCustomer(mesa1.id, { items: [{ productId: lasanha.id }] });
    s.orders.send(p.id);
    const first = s.orders.get(p.id).items[0]!;
    s.orders.addItem(p.id, { productId: refri.id });
    s.orders.cancelItem(p.id, first.id, { reason: "trocou" });
    assert.throws(() => s.orders.rejectCustomerOrder(p.id, { reason: "x" }), /já foi enviado/);
    assert.equal(s.orders.customerOrders(mesa1.id, [p.id])[0]!.status, "na_cozinha");
    // O atalho avançar envia o prato novo (pedido já aceito)
    const sent = s.orders.advance(p.id);
    assert.ok(sent.items.filter((i) => i.status !== "cancelado").every((i) => i.status === "na_fila"));
  } finally {
    api.close();
  }
});
