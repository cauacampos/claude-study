import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";

test("cadastro de clientes: telefone normalizado, único e busca por nome ou telefone", () => {
  const { s } = setup();
  const ana = s.customers.create({
    name: "Ana Souza",
    phone: "(11) 99999-0000",
    address: "Rua das Flores, 10",
    addressNotes: "apto 12",
  });
  assert.equal(ana.phone, "11999990000");
  assert.throws(() => s.customers.create({ name: "Outra", phone: "11 99999 0000" }), /já cadastrado para "Ana Souza"/);
  assert.throws(() => s.customers.create({ name: "X", phone: "123" }), /DDD/);
  s.customers.create({ name: "Bruno" });

  assert.deepEqual(s.customers.list({ q: "sou" }).map((c) => c.name), ["Ana Souza"]);
  // Telefone: só com 8 dígitos ou mais (pedaço curto de número não busca telefone)
  assert.deepEqual(s.customers.list({ q: "99999-000" }).map((c) => c.name), ["Ana Souza"]);
  assert.deepEqual(s.customers.list({ q: "(11) 99999-0000" }).map((c) => c.name), ["Ana Souza"]);
  assert.deepEqual(s.customers.list({ q: "9999-00" }), []);
  assert.equal(s.customers.list().length, 2);
});

test("delivery com cliente cadastrado usa telefone e endereço do cadastro; histórico do cliente", () => {
  const { s, lasanha } = setup();
  const ana = s.customers.create({ name: "Ana", phone: "11999990000", address: "Rua A, 1", addressNotes: "casa 2" });
  const semEndereco = s.customers.create({ name: "Bia", phone: "11988887777" });

  const o = s.orders.create({ type: "delivery", customerId: ana.id, deliveryFeeCents: 800, items: [{ productId: lasanha.id }] });
  assert.equal(o.customerName, "Ana");
  assert.equal(o.customerPhone, "11999990000");
  assert.equal(o.deliveryAddress, "Rua A, 1 - casa 2");
  assert.throws(() => s.orders.create({ type: "delivery", customerId: semEndereco.id }), /exige endereço/);

  s.orders.close(o.id, { payments: [{ method: "pix", amountCents: 5800 }] });
  const fiado = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  s.orders.close(fiado.id, { payments: [{ method: "fiado", amountCents: 5000 }] });

  const h = s.customers.history(ana.id);
  assert.equal(h.purchases, 2);
  assert.equal(h.totalSpentCents, 10800);
  assert.equal(h.averageTicketCents, 5400);
  assert.equal(h.openTabCents, 5000);
});

test("trilha do cliente: texto vazio no lugar de vazio não conta como alteração", () => {
  const { s } = setup();
  const c = s.customers.create({ name: "Rui Teste" });
  s.customers.update(c.id, { address: "", notes: "" });
  assert.equal(s.audit.list({ action: "cliente.editar" }).total, 0);
  s.customers.update(c.id, { address: "Rua Um, 1" });
  assert.deepEqual(s.audit.list({ action: "cliente.editar" }).items[0]!.details, { fields: ["endereço"] });
});
