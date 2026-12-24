import { test } from "node:test";
import assert from "node:assert/strict";
import { startApi } from "./http-helpers.js";

test("API HTTP: cria insumo, valida dados e trata 404/409", async () => {
  const api = await startApi();
  try {
    const dono = await api.as("dono");
    const created = await dono.post("/ingredients", { name: "Farinha", unit: "kg", stockQuantity: 3 });
    assert.equal(created.status, 201);
    assert.equal(created.body.stockQuantity, 3);

    const invalid = await dono.post("/ingredients", { name: "", unit: "tonelada" });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, "Dados inválidos");

    assert.equal((await dono.get("/orders/999")).status, 404);
    assert.equal((await dono.post("/ingredients", { name: "Farinha", unit: "kg" })).status, 409);
  } finally {
    api.close();
  }
});

test("API HTTP: compras — cozinha recebe, garçom não acessa, texto para o fornecedor", async () => {
  const api = await startApi();
  try {
    const dono = await api.as("dono");
    const cozinha = await api.as("cozinha");
    const garcom = await api.as("garcom");
    const ing = await dono.post("/ingredients", {
      name: "Farinha",
      unit: "kg",
      minStock: 5,
      units: [{ name: "saco", factor: 25 }],
      purchaseUnit: "saco",
    });
    assert.equal(ing.status, 201);
    const sup = await dono.post("/suppliers", { name: "Moinho Sul", document: "12.345.678/0001-90", paymentTermDays: 7 });
    assert.equal(sup.body.document, "12345678000190");

    const list = await cozinha.get("/purchases/shopping-list");
    assert.equal(list.body.groups[0].items[0].suggestedQuantity, 1); // precisa 10 kg -> 1 saco
    assert.equal((await garcom.get("/purchases/shopping-list")).status, 403);

    const po = await dono.post("/purchases", {
      supplierId: sup.body.id,
      items: [{ ingredientId: ing.body.id, quantity: 2, unitPriceCents: 9000 }],
    });
    assert.equal(po.status, 201);
    const msg = await dono.get(`/purchases/${po.body.id}/message`);
    assert.match(msg.text, /- 2 saco de Farinha/);

    assert.equal((await cozinha.post(`/purchases/${po.body.id}/cancel`, { reason: "x" })).status, 403);
    // a cozinha não muda preço nem vencimento no recebimento
    const itemId = po.body.items[0].id;
    const priced = await cozinha.post(`/purchases/${po.body.id}/receive`, {
      items: [{ itemId, quantity: 2, unitPriceCents: 999999 }],
    });
    assert.equal(priced.status, 403);
    assert.equal((await cozinha.post(`/purchases/${po.body.id}/receive`, { dueDate: "2027-01-01" })).status, 403);
    const received = await cozinha.post(`/purchases/${po.body.id}/receive`, {});
    assert.equal(received.status, 200);
    assert.equal((await dono.get(`/ingredients/${ing.body.id}`)).body.stockQuantity, 50);
  } finally {
    api.close();
  }
});

test("detalhe do pedido: quem lançou e pagamentos (a cozinha não vê pagamentos)", async () => {
  const api = await startApi();
  try {
    const lasanha = api.services.products.create({ name: "Lasanha", category: "massas", priceCents: 5000 });
    const garcom = await api.as("garcom");
    const created = await garcom.post("/orders", { type: "balcao", items: [{ productId: lasanha.id }] });
    assert.equal(created.status, 201);
    assert.equal(created.body.createdByName, "garcom");
    const caixa = await api.as("caixa");
    const total = created.body.totals.totalCents;
    assert.equal((await caixa.post(`/orders/${created.body.id}/close`, { payments: [{ method: "pix", amountCents: total }] })).status, 200);
    const detail = await caixa.get(`/orders/${created.body.id}`);
    assert.deepEqual(detail.body.payments.map((p: { method: string; amountCents: number }) => [p.method, p.amountCents]), [["pix", total]]);
    assert.ok(detail.body.payments[0].methodName);
    const kitchen = await (await api.as("cozinha")).get(`/orders/${created.body.id}`);
    assert.equal(kitchen.body.payments, undefined);
  } finally {
    api.close();
  }
});

test("API HTTP: quitar conta a pagar exige forma e é só da gestão; quem pagou vem do login", async () => {
  const api = await startApi();
  try {
    const dono = await api.as("dono");
    const caixa = await api.as("caixa");
    const conta = await dono.post("/payables", { description: "Gás", category: "gas", amountCents: 6000, dueDate: "2026-01-10" });
    assert.equal(conta.status, 201);
    assert.equal((await caixa.post(`/payables/${conta.body.id}/pay`, { method: "pix" })).status, 403);
    assert.equal((await dono.post(`/payables/${conta.body.id}/pay`, {})).status, 400);
    const paga = await dono.post(`/payables/${conta.body.id}/pay`, { method: "transferencia", reference: "DOC 99" });
    assert.equal(paga.status, 200);
    assert.equal(paga.body.payment.paidByName, "Dono");
    assert.equal(paga.body.payment.reference, "DOC 99");
    const lista = await dono.get("/payables?status=paga");
    assert.deepEqual(lista.body.map((p: { id: number }) => p.id), [conta.body.id]);
  } finally {
    api.close();
  }
});
