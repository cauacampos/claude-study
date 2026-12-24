import assert from "node:assert/strict";
import { test } from "node:test";
import { deliver, setup } from "./helpers.js";

/**
 * A API é um processo só: uma consulta que varre uma tabela que cresce para sempre prende todas as
 * telas, e só aparece depois de meses de uso. Aqui conferimos o plano do SQLite de cada consulta
 * feita nas operações do dia a dia.
 */
const SMALL = new Set(["products", "p", "ingredients", "tables", "t", "users", "payment_methods", "m", "combo_groups", "app_settings"]);

test("operações do dia a dia não varrem tabelas que crescem com o histórico", () => {
  const { s, db, lasanha, refrigerante, mesa1 } = setup();
  s.loyalty.updateSettings({ active: true, stampsRequired: 2, rewardProductId: refrigerante.id });
  const ana = s.customers.create({ name: "Ana", phone: "11999990000", loyaltyConsent: true });
  const coupon = Number(
    db.prepare("INSERT INTO coupons (code, kind, value, created_at, updated_at) VALUES ('DEZ', 'percent', 10, '', '')").run().lastInsertRowid,
  );

  const queries = new Set<string>();
  const prepare = db.prepare;
  db.prepare = function (sql: string) {
    queries.add(sql);
    return prepare.call(db, sql);
  };
  const items = [{ productId: lasanha.id, quantity: 1 }];
  const order = s.orders.create({ type: "mesa", tableId: mesa1.id, items });
  s.orders.send(order.id);
  s.orders.kitchenQueue();
  const bill = s.bills.getOpenByTable(mesa1.id);
  s.bills.addTab(bill.id, { label: "Comanda A" });
  for (const status of ["em_preparo", "pronto", "entregue"]) assert.ok(s.orders.advance(order.id), status);
  s.bills.close(bill.id, { payments: [{ method: "pix", amountCents: 5500 }] });
  for (let i = 0; i < 2; i++) {
    const counter = s.orders.create({ type: "balcao", customerId: ana.id, items });
    deliver(s, counter.id);
    s.orders.close(counter.id, { payments: [{ method: "pix", amountCents: 5000 }] });
  }
  assert.equal(s.loyalty.rewards(ana.id).length, 1);
  s.loyalty.card(ana.id);
  s.customers.history(ana.id);
  s.online.getCoupon(coupon);
  db.prepare = prepare;

  assert.ok(queries.size > 40, `só ${queries.size} consultas`);
  const scans: string[] = [];
  for (const sql of queries) {
    const params = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => null);
    for (const { detail } of db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]) {
      const table = /^SCAN (\w+)/.exec(detail)?.[1];
      if (table && table !== "CONSTANT" && !SMALL.has(table)) scans.push(`${detail} | ${sql.replace(/\s+/g, " ").slice(0, 160)}`);
      // Quase toda venda está paga: achar o cliente pelo status é varrer com outro nome.
      if (/customer_id = \?/.test(sql) && /idx_(orders|bills)_closed \(status=\?\)/.test(detail)) scans.push(`${detail} | ${sql.replace(/\s+/g, " ").slice(0, 160)}`);
    }
  }
  assert.deepEqual(scans, []);
});

test("retenção: acha os clientes parados numa passada só, não cliente por cliente", () => {
  const { s, db } = setup();
  let plan: { detail: string }[] = [];
  const prepare = db.prepare;
  db.prepare = function (sql: string) {
    plan = prepare.call(db, `EXPLAIN QUERY PLAN ${sql}`).all("") as { detail: string }[];
    return prepare.call(db, sql);
  };
  s.customers.retentionCandidates(new Date().toISOString());
  db.prepare = prepare;
  assert.ok(plan.length > 0);
  assert.deepEqual(plan.filter((p) => /CORRELATED/.test(p.detail)), []);
});
