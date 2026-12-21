import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";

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

test("pedido de balcão: fluxo completo, baixa de estoque e contas a receber", () => {
  const { s, lasanha, refrigerante, massa, refri } = setup();
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id, quantity: 2 }] });
  assert.equal(o.status, "aberto");
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 10); // ainda não foi para a cozinha

  s.orders.advance(o.id); // -> em_preparo: baixa estoque
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 9.6);
  s.orders.advance(o.id); // -> pronto

  // Item adicionado depois de ir para a cozinha: baixa na hora e volta para em_preparo
  const withDrink = s.orders.addItem(o.id, { productId: refrigerante.id });
  assert.equal(withDrink.status, "em_preparo");
  assert.equal(s.ingredients.get(refri.id).stockQuantity, 9);
  assert.equal(withDrink.totals.serviceFeeCents, 0); // balcão não tem 10%
  assert.equal(withDrink.totals.totalCents, 10700);

  const { order, receivables } = s.orders.close(o.id, {
    payments: [
      { method: "pix", amountCents: 6000 },
      { method: "cartao_credito", amountCents: 4700 },
    ],
  });
  assert.equal(order.status, "fechado");
  const credito = receivables.find((r) => r.paymentMethod === "cartao_credito")!;
  assert.equal(receivables.find((r) => r.paymentMethod === "pix")!.status, "recebida");
  assert.equal(credito.status, "pendente");
  assert.equal(credito.dueDate, addDays(today(), 30));
});

test("cancelar pedido não devolve insumos já usados", () => {
  const { s, lasanha, massa } = setup();
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  s.orders.advance(o.id);
  const canceled = s.orders.cancel(o.id, { reason: "Cliente desistiu" });
  assert.equal(canceled.status, "cancelado");
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 9.8);
  assert.throws(() => s.orders.advance(o.id), /cancelado/);
});
