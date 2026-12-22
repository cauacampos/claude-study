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

  // Separar desfaz a junção: o pedido lançado na mesa 3 volta para ela (conta nova)
  assert.throws(() => s.bills.detachTable(a.billId!, mesa1.id), /mesa principal/);
  const detached = s.bills.detachTable(a.billId!, mesa3.id);
  assert.equal(detached.orders.length, 2);
  const mesa3Bill = s.tables.get(mesa3.id).openBillId!;
  assert.equal(s.tables.get(mesa3.id).status, "ocupada");
  assert.deepEqual(s.bills.get(mesa3Bill).orders.map((o) => o.id), [c.id]);

  // Separar a mesa 2: a conta dela reabre com o pedido e o pagamento que já eram dela
  const back = s.bills.detachTable(a.billId!, mesa2.id);
  assert.deepEqual(back.orders.map((o) => o.id), [a.id]);
  assert.equal(back.totals.paidCents, 0);
  const mesa2Bill = s.bills.get(b.billId!);
  assert.equal(mesa2Bill.status, "aberta");
  assert.equal(mesa2Bill.mergedIntoBillId, null);
  assert.deepEqual(mesa2Bill.orders.map((o) => o.id), [b.id]);
  assert.equal(mesa2Bill.totals.paidCents, 100);
  assert.equal(s.tables.get(mesa2.id).openBillId, b.billId);
  assert.equal(s.tables.get(mesa2.id).status, "ocupada");
  assert.deepEqual(back.tables.map((t) => t.number), [1]);

  // Fechar cada conta libera a sua mesa
  for (const id of [a.billId!, b.billId!, mesa3Bill]) {
    for (const o of s.bills.get(id).orders) deliver(s, o.id);
    const remaining = s.bills.get(id).totals.remainingCents;
    s.bills.close(id, { payments: [{ method: "pix", amountCents: remaining }] });
  }
  for (const m of [mesa1, mesa2, mesa3]) assert.equal(s.tables.get(m.id).status, "livre");
});

test("separar mesa juntada livre e sem pedido: ela só fica livre", () => {
  const { s, mesa1, mesa2, lasanha } = setup();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.bills.joinTable(a.billId!, { tableId: mesa2.id });
  const detached = s.bills.detachTable(a.billId!, mesa2.id);
  assert.equal(detached.orders.length, 1);
  assert.equal(s.tables.get(mesa2.id).status, "livre");
  assert.equal(s.tables.get(mesa2.id).openBillId, null);
});

test("separar mesa: o que foi pago depois de juntar fica na conta principal, sem passar do total", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: refrigerante.id }] });
  const b = s.orders.create({ type: "mesa", tableId: mesa2.id, items: [{ productId: lasanha.id }] });
  s.bills.joinTable(a.billId!, { tableId: mesa2.id });
  // Pagaram quase tudo na conta juntada: separar deixaria a mesa 1 com pago maior que o total
  const total = s.bills.get(a.billId!).totals.totalCents;
  s.bills.pay(a.billId!, { payments: [{ method: "pix", amountCents: total - 100 }] });
  assert.throws(() => s.bills.detachTable(a.billId!, mesa2.id), /Não dá para separar/);
  // Nada mudou
  assert.equal(s.bills.get(b.billId!).status, "unida");
  assert.equal(s.bills.get(a.billId!).orders.length, 2);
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

test("separar mesa: comanda que volta leva os pedidos e o que já foi pago nela (sem cobrar duas vezes)", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: refrigerante.id }] });
  const bill2 = s.bills.open(mesa2.id);
  const fulano = s.bills.addTab(bill2.id, { label: "Fulano" }).parts.find((p) => p.tabId)!.tabId!;
  const b = s.orders.create({ type: "mesa", tableId: mesa2.id, tabId: fulano, items: [{ productId: lasanha.id }] });
  s.bills.joinTable(a.billId!, { tableId: mesa2.id });
  // Depois de juntar: pedido lançado pela mesa 1 na comanda do Fulano, e o Fulano paga a dele
  const c = s.orders.create({ type: "mesa", tableId: mesa1.id, tabId: fulano, items: [{ productId: refrigerante.id }] });
  const part = s.bills.get(a.billId!).parts.find((p) => p.tabId === fulano)!;
  s.bills.pay(a.billId!, { tabId: fulano, payments: [{ method: "pix", amountCents: part.totalCents }] });

  const main = s.bills.detachTable(a.billId!, mesa2.id);
  assert.deepEqual(main.orders.map((o) => o.id), [a.id]);
  assert.equal(main.totals.paidCents, 0);
  const back = s.bills.get(bill2.id);
  assert.deepEqual(back.orders.map((o) => o.id).sort(), [b.id, c.id].sort());
  const fulanoPart = back.parts.find((p) => p.tabId === fulano)!;
  assert.equal(fulanoPart.paidCents, part.totalCents);
  assert.equal(fulanoPart.remainingCents, 0);
  // Nenhum pedido da mesa 1 aponta para comanda de outra conta
  assert.ok(main.orders.every((o) => o.tabId === null));
});

test("separar mesa em cadeia: mesas, pedidos e desconto voltam para cada conta, com trilha", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const mesa3 = s.tables.create({ number: 3, seats: 4 });
  const mesa4 = s.tables.create({ number: 4, seats: 4 });
  const joao = s.users.setup({ name: "Dono Teste", username: "dono", password: "senha-de-teste-123" });
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const b = s.orders.create({ type: "mesa", tableId: mesa2.id, items: [{ productId: lasanha.id }] });
  const c = s.orders.create({ type: "mesa", tableId: mesa3.id, items: [{ productId: lasanha.id }] });
  s.bills.update(c.billId!, { discountCents: 100 });
  s.bills.joinTable(c.billId!, { tableId: mesa4.id }); // a mesa 4 (livre) entra na conta da 3
  const d = s.orders.create({ type: "mesa", tableId: mesa4.id, items: [{ productId: refrigerante.id }] });
  s.bills.joinTable(b.billId!, { tableId: mesa3.id }); // conta da 3 unida à da 2
  s.bills.joinTable(a.billId!, { tableId: mesa2.id }); // conta da 2 unida à da 1
  assert.equal(s.bills.get(a.billId!).totals.discountCents, 100);
  assert.deepEqual(s.bills.get(a.billId!).tables.map((t) => t.number), [1, 2, 3, 4]);

  // Separar a mesa 3: a conta dela reabre com a mesa 4, o pedido da 4 e o desconto
  const main = s.bills.detachTable(a.billId!, mesa3.id, joao.id);
  assert.deepEqual(main.tables.map((t) => t.number), [1, 2]);
  assert.equal(main.totals.discountCents, 0);
  const back3 = s.bills.get(c.billId!);
  assert.equal(back3.status, "aberta");
  assert.deepEqual(back3.tables.map((t) => t.number), [3, 4]);
  assert.deepEqual(back3.orders.map((o) => o.id).sort(), [c.id, d.id].sort());
  assert.equal(back3.totals.discountCents, 100);
  assert.equal(s.tables.get(mesa4.id).openBillId, c.billId);

  // Separar a mesa 2: a conta dela reabre sem desconto (o desconto era da 3)
  s.bills.detachTable(a.billId!, mesa2.id, joao.id);
  const back2 = s.bills.get(b.billId!);
  assert.equal(back2.status, "aberta");
  assert.deepEqual(back2.orders.map((o) => o.id), [b.id]);
  assert.equal(back2.totals.discountCents, 0);
  assert.equal(s.bills.get(a.billId!).totals.discountCents, 0);

  // A troca de desconto ficou na trilha, com quem separou
  const log = s.audit.list({ action: "desconto.conta" }).items.filter((e) => e.username === "dono");
  assert.deepEqual(
    log.map((e) => [e.entityId, e.details]).sort(),
    // A conta 1 perde o desconto que voltou para a 3 (que já guardava os seus 100), e a conta
    // do meio (mesa 2) deixa de contá-lo
    [
      [a.billId, { fromCents: 100, toCents: 0 }],
      [b.billId, { fromCents: 100, toCents: 0 }],
    ].sort(),
  );
});

test("separar mesa em cadeia: pagamento de comanda segue a comanda, não a conta de origem", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const mesa4 = s.tables.create({ number: 4, seats: 4 });
  const c = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const b = s.orders.create({ type: "mesa", tableId: mesa2.id, items: [{ productId: lasanha.id }] });
  const billD = s.bills.open(mesa4.id);
  const ana = s.bills.addTab(billD.id, { label: "Ana" }).parts.find((p) => p.tabId)!.tabId!;
  const d = s.orders.create({ type: "mesa", tableId: mesa4.id, tabId: ana, items: [{ productId: refrigerante.id }] });
  s.bills.joinTable(b.billId!, { tableId: mesa4.id }); // D unida a B
  const anaTotal = s.bills.get(b.billId!).parts.find((p) => p.tabId === ana)!.totalCents;
  s.bills.pay(b.billId!, { tabId: ana, payments: [{ method: "pix", amountCents: anaTotal }] }); // Ana paga dentro de B
  s.bills.joinTable(c.billId!, { tableId: mesa2.id }); // B unida a C

  // Separar a mesa 2: B reabre sem levar o pagamento da Ana (a comanda dela fica em C)
  s.bills.detachTable(c.billId!, mesa2.id);
  assert.equal(s.bills.get(b.billId!).totals.paidCents, 0);
  const anaPart = s.bills.get(c.billId!).parts.find((p) => p.tabId === ana)!;
  assert.deepEqual(anaPart.orderIds, [d.id]);
  assert.equal(anaPart.remainingCents, 0);
});

test("separar mesa: pedido numa comanda já paga que fica na conta não muda de conta", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  const b = s.orders.create({ type: "mesa", tableId: mesa2.id, items: [{ productId: lasanha.id }] });
  s.bills.joinTable(a.billId!, { tableId: mesa2.id });
  const joao = s.bills.addTab(a.billId!, { label: "João" }).parts.find((p) => p.tabId)!.tabId!;
  const pizza = s.orders.create({ type: "mesa", tableId: mesa2.id, tabId: joao, items: [{ productId: refrigerante.id }] });
  const joaoTotal = s.bills.get(a.billId!).parts.find((p) => p.tabId === joao)!.totalCents;
  s.bills.pay(a.billId!, { tabId: joao, payments: [{ method: "pix", amountCents: joaoTotal }] });

  const main = s.bills.detachTable(a.billId!, mesa2.id);
  // O pedido pago do João (lançado pela mesa 2) fica na conta onde foi pago
  assert.deepEqual(main.orders.map((o) => o.id).sort(), [a.id, pizza.id].sort());
  assert.equal(main.parts.find((p) => p.tabId === joao)!.remainingCents, 0);
  // A mesa 2 volta só com o que é dela e não paga a pizza de novo
  assert.deepEqual(s.bills.get(b.billId!).orders.map((o) => o.id), [b.id]);
});

test("separar mesa: comanda já paga com taxa de serviço diferente é recusada", () => {
  const { s, mesa1, mesa2, lasanha } = setup();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  s.bills.update(a.billId!, { serviceFeePercent: 0 });
  const bill2 = s.bills.open(mesa2.id);
  const fulano = s.bills.addTab(bill2.id, { label: "Fulano" }).parts.find((p) => p.tabId)!.tabId!;
  s.orders.create({ type: "mesa", tableId: mesa2.id, tabId: fulano, items: [{ productId: lasanha.id }] });
  s.bills.joinTable(a.billId!, { tableId: mesa2.id });
  const part = s.bills.get(a.billId!).parts.find((p) => p.tabId === fulano)!;
  s.bills.pay(a.billId!, { tabId: fulano, payments: [{ method: "pix", amountCents: part.totalCents }] });
  assert.throws(() => s.bills.detachTable(a.billId!, mesa2.id), /outra taxa de serviço/);
  assert.equal(s.bills.get(bill2.id).status, "unida");
});

test("nome da mesa: o primeiro pedido com nome dá nome à mesa; os seguintes não trocam", () => {
  const { s, mesa1, mesa2, lasanha, refrigerante } = setup();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] }); // sem nome
  assert.equal(s.bills.get(a.billId!).customerName, null);
  s.orders.create({ type: "mesa", tableId: mesa1.id, customerName: "Cláudio", items: [{ productId: refrigerante.id }] });
  s.orders.create({ type: "mesa", tableId: mesa1.id, customerName: "Marina", items: [{ productId: refrigerante.id }] });
  const bill = s.bills.get(a.billId!);
  assert.equal(bill.customerName, "Cláudio");
  assert.deepEqual(bill.orders.map((o) => o.customerName), [null, "Cláudio", "Marina"]);

  // Mesa aberta com nome não é trocada pelo pedido
  const b = s.bills.open(mesa2.id, { customerName: "Família Souza" });
  s.orders.create({ type: "mesa", tableId: mesa2.id, customerName: "Pedro", items: [{ productId: lasanha.id }] });
  assert.equal(s.bills.get(b.id).customerName, "Família Souza");

  // A equipe pode trocar ou apagar o nome
  assert.equal(s.bills.update(a.billId!, { customerName: "Aniversário" }).customerName, "Aniversário");
  assert.equal(s.bills.update(a.billId!, { customerName: null }).customerName, null);
});

test("nome da mesa: não vem do cadastro do cliente, de comanda individual nem do QR", () => {
  const { s, mesa1, mesa2, lasanha } = setup();
  const ana = s.customers.create({ name: "Ana Cadastro", phone: "11999990000" });
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, customerId: ana.id, items: [{ productId: lasanha.id }] });
  assert.equal(s.bills.get(a.billId!).customerName, null); // nome do cadastro não vai para a conta
  const bill2 = s.bills.open(mesa2.id);
  const tab = s.bills.addTab(bill2.id, { label: "Pedro" }).parts.find((p) => p.tabId)!.tabId!;
  s.orders.create({ type: "mesa", tableId: mesa2.id, tabId: tab, customerName: "Pedro", items: [{ productId: lasanha.id }] });
  assert.equal(s.bills.get(bill2.id).customerName, null);
});
