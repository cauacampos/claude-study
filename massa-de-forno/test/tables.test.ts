import { test } from "node:test";
import assert from "node:assert/strict";
import { deliver, setup } from "./helpers.js";

test("comandas individuais: cada pessoa paga a sua e a mesa só libera quando tudo é pago", () => {
  const { s, mesa1, lasanha, refrigerante } = setup();
  const bill = s.bills.open(mesa1.id);
  const withTabs = s.bills.addTab(s.bills.addTab(bill.id, { label: "João" }).id, { label: "Maria" });
  const [joao, maria] = withTabs.parts as [(typeof withTabs.parts)[0], (typeof withTabs.parts)[0]];

  const o1 = s.orders.create({ type: "mesa", tableId: mesa1.id, tabId: joao.tabId!, items: [{ productId: lasanha.id }] });
  const o2 = s.orders.create({ type: "mesa", tableId: mesa1.id, tabId: maria.tabId!, items: [{ productId: refrigerante.id }] });
  const o3 = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: refrigerante.id }] }); // sem comanda
  for (const o of [o1, o2, o3]) deliver(s, o.id);

  let b = s.bills.get(bill.id);
  assert.deepEqual(
    b.parts.map((p) => [p.label, p.totalCents]),
    [
      ["João", 5500], // 5000 + 10%
      ["Maria", 770],
      ["Geral (sem comanda)", 770],
    ],
  );

  // João paga a dele e vai embora; a mesa continua ocupada
  assert.throws(() => s.bills.pay(bill.id, { tabId: joao.tabId!, payments: [{ method: "pix", amountCents: 6000 }] }), /maior que o que falta/);
  b = s.bills.pay(bill.id, { tabId: joao.tabId!, payments: [{ method: "pix", amountCents: 5500 }] }).bill;
  assert.equal(b.parts[0]!.remainingCents, 0);
  assert.equal(b.totals.paidCents, 5500);
  assert.equal(b.totals.remainingCents, 1540);
  assert.equal(s.tables.get(mesa1.id).status, "ocupada");

  // Fechar exige pagar exatamente o que falta
  assert.throws(() => s.bills.close(bill.id, {}), /faltam 1540/);
  const { bill: closed, receivables } = s.bills.close(bill.id, { payments: [{ method: "dinheiro", amountCents: 1540 }] });
  assert.equal(closed.status, "paga");
  assert.equal(receivables.length, 1);
  assert.equal(s.tables.get(mesa1.id).status, "livre");
});

test("pagamento parcial sem comanda, divisão igual e pré-conta", () => {
  const { s, mesa1, lasanha } = setup();
  const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id, quantity: 2 }] });
  deliver(s, o.id);
  const billId = o.billId!;
  // 2 x 5000 + 10% = 11000; 3 pessoas: 3667 + 3667 + 3666
  assert.deepEqual(s.bills.split(billId, 3).sharesCents, [3667, 3667, 3666]);

  s.bills.pay(billId, { payments: [{ method: "pix", amountCents: 3667 }] });
  assert.deepEqual(s.bills.split(billId, 2).sharesCents, [3667, 3666]);

  const receipt = s.bills.receipt(billId);
  assert.match(receipt, /CONFERENCIA DE CONTA/);
  assert.match(receipt, /2x Lasanha +R\$ 100,00/);
  assert.match(receipt, /Servico \(10%\) +R\$ 10,00/);
  assert.match(receipt, /FALTA PAGAR +R\$ 73,33/);
  assert.ok(receipt.split("\n").every((l) => l.length <= 42));

  // Desconto não pode deixar o total abaixo do que já foi pago
  assert.throws(() => s.bills.update(billId, { discountCents: 9000 }), /menor que o já pago/);
});

test("juntar mesas: mesa livre entra na conta; mesa com conta tem a conta unida", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const mesa3 = s.tables.create({ number: 3, seats: 4 });
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const b = s.orders.create({ type: "mesa", tableId: mesa2.id, items: [{ productId: refrigerante.id }] });
  s.bills.pay(b.billId!, { payments: [{ method: "pix", amountCents: 100 }] }); // a mesa 2 já tinha pago algo

  // Junta a mesa 3 (livre) e a mesa 2 (com conta) à conta da mesa 1
  s.bills.joinTable(a.billId!, { tableId: mesa3.id });
  const joined = s.bills.joinTable(a.billId!, { tableId: mesa2.id });
  assert.deepEqual(joined.tables.map((t) => t.number), [1, 2, 3]);
  assert.equal(joined.orders.length, 2);
  assert.equal(joined.totals.paidCents, 100); // pagamento da mesa 2 veio junto
  assert.equal(s.bills.get(b.billId!).status, "unida");
  assert.equal(s.tables.get(mesa2.id).openBillId, a.billId);

  // Pedido lançado na mesa 3 cai na mesma conta
  const c = s.orders.create({ type: "mesa", tableId: mesa3.id, items: [{ productId: refrigerante.id }] });
  assert.equal(c.billId, a.billId);

  // Separar a mesa 3: ela fica livre, os pedidos continuam na conta
  assert.throws(() => s.bills.detachTable(a.billId!, mesa1.id), /mesa principal/);
  const detached = s.bills.detachTable(a.billId!, mesa3.id);
  assert.equal(s.tables.get(mesa3.id).status, "livre");
  assert.equal(detached.orders.length, 3);

  // Fechar a conta libera todas as mesas dela
  for (const o of detached.orders) deliver(s, o.id);
  const remaining = s.bills.get(a.billId!).totals.remainingCents;
  s.bills.close(a.billId!, { payments: [{ method: "pix", amountCents: remaining }] });
  assert.equal(s.tables.get(mesa1.id).status, "livre");
  assert.equal(s.tables.get(mesa2.id).status, "livre");
});

test("transferir a conta de mesa e dividir a mesa movendo pedidos", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const mesa3 = s.tables.create({ number: 3, seats: 4 });
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const b = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: refrigerante.id }] });

  // Clientes mudaram para a mesa 2
  assert.throws(() => s.bills.transfer(a.billId!, { toTableId: mesa1.id }), /conta/);
  const moved = s.bills.transfer(a.billId!, { toTableId: mesa2.id });
  assert.equal(moved.tableNumber, 2);
  assert.equal(s.tables.get(mesa1.id).status, "livre");
  assert.equal(s.orders.get(a.id).tableId, mesa2.id);

  // Parte do grupo vai para a mesa 3 com o refrigerante: conta separada
  const { from, to } = s.bills.moveOrders(a.billId!, { orderIds: [b.id], toTableId: mesa3.id });
  assert.deepEqual(from.orders.map((o) => o.id), [a.id]);
  assert.deepEqual(to.orders.map((o) => o.id), [b.id]);
  assert.equal(to.tableNumber, 3);
  assert.equal(s.tables.get(mesa3.id).status, "ocupada");
});
