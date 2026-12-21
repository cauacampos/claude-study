import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";

/** Leva o pedido até "entregue": envia à cozinha (na fila) -> em preparo -> pronto -> entregue. */
function deliver(s: ReturnType<typeof setup>["s"], orderId: number) {
  s.orders.send(orderId);
  s.orders.advance(orderId);
  s.orders.advance(orderId);
  return s.orders.advance(orderId);
}

test("mesa continua ocupada com o pedido entregue e só é liberada ao pagar a conta", () => {
  const { s, mesa1, lasanha, refrigerante } = setup();

  // Primeiro pedido abre a conta da mesa
  const macarrao = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id, quantity: 2 }] });
  const billId = macarrao.billId!;
  assert.ok(billId);
  assert.equal(s.tables.get(mesa1.id).status, "ocupada");
  assert.equal(s.tables.get(mesa1.id).openBillId, billId);

  // O macarrão chega na mesa: pedido concluído, mas a mesa NÃO é liberada
  assert.equal(deliver(s, macarrao.id).status, "entregue");
  assert.equal(s.tables.get(mesa1.id).status, "ocupada");

  // Pedido de mesa não é pago sozinho
  assert.throws(
    () => s.orders.close(macarrao.id, { payments: [{ method: "pix", amountCents: 10000 }] }),
    /conta da mesa/,
  );

  // Os clientes pedem mais: segundo pedido entra na MESMA conta
  const bebida = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: refrigerante.id }] });
  assert.equal(bebida.billId, billId);

  // Não dá para pagar com pedido ainda não entregue
  assert.throws(() => s.bills.close(billId, { payments: [{ method: "pix", amountCents: 11770 }] }), /não entregues/);
  deliver(s, bebida.id);

  // Conta: 2 x 5000 + 700 = 10700; +10% serviço = 1070 -> 11770
  const bill = s.bills.getOpenByTable(mesa1.id);
  assert.equal(bill.orders.length, 2);
  assert.deepEqual(bill.totals, { subtotalCents: 10700, serviceFeeCents: 1070, discountCents: 0, totalCents: 11770 });

  assert.throws(() => s.bills.close(billId, { payments: [{ method: "pix", amountCents: 100 }] }), /Pagamentos somam/);

  const { bill: paid, receivables } = s.bills.close(billId, {
    payments: [
      { method: "pix", amountCents: 6000 },
      { method: "cartao_credito", amountCents: 5770 },
    ],
  });
  assert.equal(paid.status, "paga");
  assert.ok(paid.orders.every((o) => o.status === "fechado"));
  assert.equal(s.tables.get(mesa1.id).status, "livre");
  assert.equal(s.tables.get(mesa1.id).openBillId, null);
  assert.equal(receivables.length, 2);
  assert.ok(receivables.every((r) => r.billId === billId));
  assert.equal(receivables.find((r) => r.paymentMethod === "cartao_credito")!.dueDate, addDays(today(), 30));

  const summary = s.reports.summary();
  assert.equal(summary.sales.closedSales, 1); // uma conta de mesa = uma venda
  assert.equal(summary.sales.revenueCents, 11770);
  assert.deepEqual(summary.sales.byChannel, { mesa: { sales: 1, revenueCents: 11770 } });
  assert.equal(summary.finance.receivablesPendingCents, 5770);

  // Próximos clientes na mesma mesa: conta nova
  const proximo = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  assert.notEqual(proximo.billId, billId);
});

test("conta da mesa: abrir antes de pedir, desconto e recusa dos 10%", () => {
  const { s, mesa1, lasanha } = setup();
  const aberta = s.bills.open(mesa1.id, { customerName: "Família Souza" });
  assert.equal(s.tables.get(mesa1.id).status, "ocupada");
  assert.throws(() => s.bills.open(mesa1.id), /já tem a conta/);

  const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  assert.equal(o.billId, aberta.id);
  deliver(s, o.id);

  s.bills.update(aberta.id, { serviceFeePercent: 0 });
  const { bill } = s.bills.close(aberta.id, { discountCents: 500, payments: [{ method: "fiado", amountCents: 4500 }] });
  assert.equal(bill.totals.totalCents, 4500);
  assert.equal(bill.status, "paga");
});

test("cancelar um pedido mantém a mesa ocupada; conta sem nada a pagar fecha sem pagamento", () => {
  const { s, mesa1, lasanha } = setup();
  const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.orders.cancel(o.id, { reason: "Pedido errado" });
  assert.equal(s.tables.get(mesa1.id).status, "ocupada");

  const { bill, receivables } = s.bills.close(o.billId!, {});
  assert.equal(bill.status, "cancelada");
  assert.equal(receivables.length, 0);
  assert.equal(s.tables.get(mesa1.id).status, "livre");
});

test("mesa com conta aberta não pode ser marcada como livre/inativa; mesa inativa não abre conta", () => {
  const { s, mesa1, mesa2, lasanha } = setup();
  s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  assert.throws(() => s.tables.setStatus(mesa1.id, { status: "livre" }), /conta/);
  s.tables.setStatus(mesa2.id, { status: "inativa" });
  assert.throws(() => s.orders.create({ type: "mesa", tableId: mesa2.id }), /inativa/);
});

test("pedido de mesa não aceita taxa de serviço nem desconto próprios", () => {
  const { s, mesa1 } = setup();
  assert.throws(() => s.orders.create({ type: "mesa", tableId: mesa1.id, serviceFeePercent: 5 }), /conta da mesa/);
  const o = s.orders.create({ type: "mesa", tableId: mesa1.id });
  assert.throws(() => s.orders.update(o.id, { discountCents: 100 }), /conta da mesa/);
});
