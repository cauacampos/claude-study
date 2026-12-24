import { test } from "node:test";
import assert from "node:assert/strict";
import { deliver, setup } from "./helpers.js";
import { addDays, localParts, today } from "../src/shared/dates.js";
import { openDatabase } from "../src/db/connection.js";
import { ReportsService } from "../src/modules/reports/reports.service.js";
import { createServices } from "../src/services.js";
import { Turns } from "../src/shared/turns.js";

/** Cenário: uma mesa (garçom, 2 lasanhas, Pix) e um balcão (caixa, lasanha + refri, crédito). */
function scenario() {
  const ctx = setup();
  const { s, mesa1, lasanha, refrigerante } = ctx;
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha123" });
  const garcom = s.users.create({ name: "Bia", username: "bia", password: "senha123", role: "garcom" }, dono);
  const caixa = s.users.create({ name: "Caio", username: "caio", password: "senha123", role: "caixa" }, dono);

  const mesa = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id, quantity: 2 }] }, garcom.id);
  deliver(s, mesa.id);
  s.bills.close(mesa.billId!, { payments: [{ method: "pix", amountCents: 11000 }] });

  const balcao = s.orders.create(
    { type: "balcao", items: [{ productId: lasanha.id }, { productId: refrigerante.id }] },
    caixa.id,
  );
  s.orders.close(balcao.id, { payments: [{ method: "cartao_credito", amountCents: 5700 }] });
  return { ...ctx, garcom, caixa };
}

test("datas no fuso do restaurante: venda às 22h30 de segunda conta na segunda", async () => {
  // 01:30 UTC de terça = 22:30 de segunda em São Paulo (UTC-3)
  assert.deepEqual(localParts("2025-06-03T01:30:00.000Z"), { date: "2025-06-02", hour: 22, weekday: 1 });

  const { s, db } = scenario();
  db.prepare("UPDATE orders SET closed_at = '2025-06-03T01:30:00.000Z' WHERE type = 'balcao'").run();
  const segunda = await s.reports.salesByTime({ from: "2025-06-02" });
  assert.equal(segunda.byHour[22]!.sales, 1);
  assert.equal(segunda.byWeekday[1]!.revenueCents, 5700);
  assert.equal(segunda.byWeekday[1]!.days, 1);
  assert.equal((await s.reports.summary({ from: "2025-06-03" })).sales.byChannel.balcao, undefined);
});

test("resumo com taxas, produtos (curva ABC), CMV real e garçons", async () => {
  const { s, garcom, caixa } = scenario();

  const summary = await s.reports.summary();
  assert.equal(summary.sales.closedSales, 2);
  assert.equal(summary.sales.revenueCents, 16700);
  assert.equal(summary.sales.feesCents, 200); // 3,5% de R$ 57,00
  assert.equal(summary.sales.netRevenueCents, 16500);

  const { products } = await s.reports.products();
  assert.deepEqual(
    products.map((p) => [p.productName, p.quantity, p.revenueCents, p.abcClass]),
    [
      ["Lasanha", 3, 15000, "A"],
      ["Refrigerante", 1, 700, "C"],
    ],
  );
  assert.equal(products[1]!.cumulativePercent, 100);

  // Lasanha: 0,2 kg de massa (R$ 10/kg) + 0,1 kg de queijo (R$ 40/kg) = R$ 6,00; refri R$ 3,00
  const cmv = await s.reports.cmv();
  assert.equal(cmv.cmvCents, 3 * 600 + 300);
  assert.equal(cmv.productRevenueCents, 15700);
  assert.equal(cmv.cmvPercent, 13.38);
  assert.deepEqual(
    cmv.byIngredient.map((i) => [i.name, i.quantity, i.costCents]),
    [
      ["Queijo", 0.3, 1200],
      ["Massa", 0.6, 600],
      ["Refri", 1, 300],
    ],
  );

  const { waiters } = await s.reports.waiters();
  assert.deepEqual(
    waiters.map((w) => [w.userId, w.sales, w.revenueCents, w.serviceFeeCents]),
    [
      [garcom.id, 1, 11000, 1000],
      [caixa.id, 1, 5700, 0],
    ],
  );

  const prep = await s.reports.prepTimes();
  // as 2 da mesa e a do balcão (enviada à cozinha ao pagar)
  assert.equal(prep.byProduct.find((p) => p.productName === "Lasanha")!.items, 3);
  assert.ok(prep.bySector.some((x) => x.sector === "cozinha"));
});

test("perdas, DRE do mês e fluxo de caixa projetado", async () => {
  const { s, massa, queijo } = scenario();
  s.ingredients.addMovement(massa.id, { type: "saida", quantity: 1, reason: "Quebra" });
  s.ingredients.addMovement(queijo.id, { type: "ajuste", quantity: s.ingredients.get(queijo.id).stockQuantity - 0.5 });

  const losses = s.reports.losses();
  assert.equal(losses.registeredCents, 1000);
  assert.equal(losses.inventoryDifferenceCents, 2000);
  assert.equal(losses.totalCents, 3000);
  assert.deepEqual(
    losses.byReason.map((r) => r.reason),
    ["Diferença de inventário", "Quebra"],
  );

  s.payables.create({ description: "Aluguel", category: "aluguel", amountCents: 100000, dueDate: today() });
  s.payables.create({ description: "Queijos", category: "fornecedor", amountCents: 50000, dueDate: today() });
  s.payables.create({ description: "Gás", category: "gas", amountCents: 20000, dueDate: addDays(today(), -1) });

  const dre = await s.reports.dre({ from: today() });
  assert.equal(dre.grossRevenueCents, 16700);
  assert.equal(dre.paymentFeesCents, 200);
  assert.equal(dre.cmvCents, 2100);
  assert.equal(dre.lossesCents, 3000);
  assert.equal(dre.grossProfitCents, 16700 - 200 - 2100 - 3000);
  // compra de fornecedor vira estoque (entra no CMV), não despesa
  assert.deepEqual(dre.expenses, [{ category: "aluguel", amountCents: 100000 }]);
  assert.equal(dre.resultCents, 11400 - 100000);
  assert.equal((await s.reports.dre()).period.from, `${today().slice(0, 7)}-01`);

  const flow = s.reports.cashFlow({ days: 31, openingBalanceCents: 200000 });
  assert.equal(flow.days.length, 31);
  assert.equal(flow.overduePayablesCents, 20000);
  // hoje: aluguel + queijos + gás atrasado
  assert.equal(flow.days[0]!.outflowCents, 170000);
  // em 30 dias: o crédito do balcão, pelo valor líquido
  assert.equal(flow.days[30]!.inflowCents, 5500);
  assert.equal(flow.closingBalanceCents, 200000 - 170000 + 5500);
  assert.deepEqual(flow.lowestBalance, { date: today(), balanceCents: 30000 });
});

test("todo o período: do primeiro registro até hoje, sem o limite de um ano", async () => {
  const { s, db } = scenario();
  // O estoque foi cadastrado há 800 dias, a primeira venda (a mesa) foi há 500 e o balcão é de hoje.
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  db.prepare("UPDATE ingredient_movements SET created_at = ? WHERE id = (SELECT MIN(id) FROM ingredient_movements)").run(ago(800));
  db.prepare("UPDATE orders SET created_at = ?, closed_at = ? WHERE type = 'mesa'").run(ago(500), ago(500));
  db.prepare("UPDATE table_bills SET opened_at = ?, closed_at = ?").run(ago(500), ago(500));

  const first = localParts(ago(800)).date;
  assert.deepEqual(s.reports.range({ all: "true" }), { from: first, to: today() });
  assert.equal((await s.reports.summary()).sales.closedSales, 1);
  const all = await s.reports.summary({ all: "true" });
  assert.equal(all.sales.closedSales, 2);
  assert.equal(all.sales.revenueCents, 16700);
  assert.equal(all.sales.feesCents, 200);
  assert.equal((await s.reports.products({ all: "true" })).products[0]!.quantity, 3);
  assert.equal((await s.reports.waiters({ all: "true" })).waiters.length, 2);
  assert.equal((await s.reports.prepTimes({ all: "true" })).bySector[0]!.items, 4);

  // A média por dia da semana conta desde a primeira venda, não desde o cadastro do estoque.
  const days = (await s.reports.salesByTime({ all: "true" })).byWeekday.reduce((n, d) => n + d.days, 0);
  assert.equal(days, 501);

  // As datas à escolha continuam limitadas, e "all" só aceita true.
  await assert.rejects(s.reports.summary({ from: first, to: today() }), /um ano/);
  await assert.rejects(s.reports.summary({ all: "sim" as "true" }));
});

test("todo o período num sistema vazio é só o dia de hoje", async () => {
  const s = createServices(openDatabase(":memory:"));
  assert.deepEqual(s.reports.range({ all: "true" }), { from: today(), to: today() });
  assert.equal((await s.reports.summary({ all: "true" })).sales.closedSales, 0);
});

test("relatórios em lotes: mesmo resultado, sem prender a API, e param quando a tela desiste", async () => {
  const { s, db } = scenario();
  const deps = { orders: s.orders, bills: s.bills };
  const [whole, oneByOne] = [new ReportsService(db, deps, 1000), new ReportsService(db, deps, 1)];
  for (const name of ["summary", "products", "cmv", "salesByTime", "waiters", "prepTimes"] as const) {
    assert.deepEqual(await oneByOne[name]({ all: "true" }), await whole[name]({ all: "true" }), name);
  }
  assert.deepEqual(await oneByOne.dre(), await whole.dre());

  // Entre um lote e outro, quem está na fila (caixa, cozinha) é atendido antes de o relatório acabar.
  const order: string[] = [];
  const report = oneByOne.summary({ all: "true" }).then(() => order.push("relatório"));
  setImmediate(() => order.push("cozinha"));
  await report;
  assert.deepEqual(order, ["cozinha", "relatório"]);

  const stop = new AbortController();
  const abandoned = oneByOne.summary({ all: "true" }, stop.signal);
  stop.abort();
  await assert.rejects(abandoned, { name: "AbortError" });
});

test("no máximo dois relatórios longos por vez; os curtos não esperam e quem desiste na fila nem começa", async () => {
  const { s, db } = scenario();
  // O primeiro registro há 500 dias torna "todo o período" longo; as vendas são de hoje.
  db.prepare("UPDATE ingredient_movements SET created_at = ? WHERE id = (SELECT MIN(id) FROM ingredient_movements)").run(
    new Date(Date.now() - 500 * 86_400_000).toISOString(),
  );
  const reports = new ReportsService(db, { orders: s.orders, bills: s.bills }, 1);
  const done: string[] = [];
  const stop = new AbortController();
  const long = ["a", "b", "c", "d"].map((name) =>
    reports.summary({ all: "true" }, name === "c" || name === "d" ? stop.signal : undefined).then(
      (r) => done.push(`${name}: ${r.sales.closedSales}`),
      (err: Error) => done.push(`${name}: ${err.name}`),
    ),
  );
  stop.abort();
  const today = reports.summary().then(() => done.push("hoje"));
  await Promise.all([...long, today]);
  assert.deepEqual(done.slice(0, 3).sort(), ["a: 2", "b: 2", "hoje"]);
  assert.deepEqual(done.slice(3), ["c: AbortError", "d: AbortError"]);

  // Dois desistiram na fila: se um deles não devolvesse a vaga, este ficaria esperando para sempre.
  assert.equal((await reports.summary({ all: "true" })).sales.closedSales, 2);
  const turns = new Turns(1);
  const leave = await turns.enter();
  let entered = false;
  const second = turns.enter().then((next) => ((entered = true), next));
  await new Promise(setImmediate);
  assert.equal(entered, false);
  leave();
  leave(); // liberar duas vezes não abre vaga a mais
  (await second)();
  assert.equal(entered, true);
});
