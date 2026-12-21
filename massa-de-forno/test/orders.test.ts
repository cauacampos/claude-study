import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";

test("fluxo completo de pedido de mesa", () => {
  const { s, mesa1, lasanha, refrigerante, massa, refri } = setup();

  const order = s.orders.create({
    type: "mesa",
    tableId: mesa1.id,
    items: [{ productId: lasanha.id, quantity: 2, notes: "bem quente" }],
  });
  assert.equal(order.status, "aberto");
  assert.equal(s.tables.get(mesa1.id).status, "ocupada");
  assert.equal(s.tables.get(mesa1.id).openOrderId, order.id);

  // Ainda não foi para a cozinha: estoque intacto
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 10);

  s.orders.advance(order.id); // -> em_preparo: baixa estoque
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 9.6);

  s.orders.advance(order.id); // -> pronto
  s.orders.advance(order.id); // -> entregue

  // Cliente pede mais uma bebida depois: baixa na hora e volta para em_preparo
  const withDrink = s.orders.addItem(order.id, { productId: refrigerante.id });
  assert.equal(withDrink.status, "em_preparo");
  assert.equal(s.ingredients.get(refri.id).stockQuantity, 9);

  // 2 x 5000 + 700 = 10700; +10% serviço = 1070 -> 11770
  assert.equal(withDrink.totals.subtotalCents, 10700);
  assert.equal(withDrink.totals.serviceFeeCents, 1070);
  assert.equal(withDrink.totals.totalCents, 11770);

  const { order: closed, receivables } = s.orders.close(order.id, {
    payments: [
      { method: "pix", amountCents: 6000 },
      { method: "cartao_credito", amountCents: 5770 },
    ],
  });
  assert.equal(closed.status, "fechado");
  assert.equal(s.tables.get(mesa1.id).status, "livre");
  assert.equal(s.tables.get(mesa1.id).openOrderId, null);

  const pix = receivables.find((r) => r.paymentMethod === "pix")!;
  const credito = receivables.find((r) => r.paymentMethod === "cartao_credito")!;
  assert.equal(pix.status, "recebida");
  assert.equal(credito.status, "pendente");
  assert.equal(credito.dueDate, addDays(today(), 30));

  const summary = s.reports.summary();
  assert.equal(summary.sales.closedOrders, 1);
  assert.equal(summary.sales.revenueCents, 11770);
  assert.equal(summary.finance.receivablesPendingCents, 5770);
});

test("mesa não aceita dois pedidos abertos nem pedido se estiver inativa", () => {
  const { s, mesa1, mesa2 } = setup();
  s.orders.create({ type: "mesa", tableId: mesa1.id });
  assert.throws(() => s.orders.create({ type: "mesa", tableId: mesa1.id }), /já tem o pedido/);
  s.tables.setStatus(mesa2.id, { status: "inativa" });
  assert.throws(() => s.orders.create({ type: "mesa", tableId: mesa2.id }), /inativa/);
});

test("delivery exige endereço e telefone e soma a taxa de entrega", () => {
  const { s, lasanha } = setup();
  assert.throws(() => s.orders.create({ type: "delivery", items: [] }), /endereço/);
  const o = s.orders.create({
    type: "delivery",
    customerName: "Ana",
    customerPhone: "11999990000",
    deliveryAddress: "Rua das Flores, 10",
    deliveryFeeCents: 800,
    items: [{ productId: lasanha.id }],
  });
  assert.equal(o.totals.serviceFeeCents, 0);
  assert.equal(o.totals.totalCents, 5800);
});

test("pagamentos precisam somar o total do pedido", () => {
  const { s, lasanha } = setup();
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.close(o.id, { payments: [{ method: "dinheiro", amountCents: 4000 }] }), /Pagamentos somam/);
  // com desconto de 1000 fecha com 4000
  const { order } = s.orders.close(o.id, { discountCents: 1000, payments: [{ method: "dinheiro", amountCents: 4000 }] });
  assert.equal(order.status, "fechado");
});

test("fiado exige nome do cliente", () => {
  const { s, lasanha } = setup();
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.close(o.id, { payments: [{ method: "fiado", amountCents: 5000 }] }), /nome do cliente/);
});

test("item que já foi para a cozinha não pode ser removido", () => {
  const { s, lasanha, refrigerante } = setup();
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  const withDrink = s.orders.addItem(o.id, { productId: refrigerante.id });
  const drink = withDrink.items.find((i) => i.productId === refrigerante.id)!;
  // ainda aberto: pode remover
  assert.equal(s.orders.removeItem(o.id, drink.id).items.length, 1);

  const inKitchen = s.orders.advance(o.id);
  assert.throws(() => s.orders.removeItem(o.id, inKitchen.items[0]!.id), /cozinha/);
});

test("cancelar libera a mesa e não devolve insumos já usados", () => {
  const { s, mesa1, lasanha, massa } = setup();
  const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.orders.advance(o.id);
  const canceled = s.orders.cancel(o.id, { reason: "Cliente desistiu" });
  assert.equal(canceled.status, "cancelado");
  assert.equal(s.tables.get(mesa1.id).status, "livre");
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 9.8);
  assert.throws(() => s.orders.advance(o.id), /cancelado/);
});
