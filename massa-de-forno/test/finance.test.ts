import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";

test("contas a pagar: vencida, pagar e não pagar duas vezes", () => {
  const { s } = setup();
  const vencida = s.payables.create({
    description: "Gás",
    category: "gas",
    amountCents: 30000,
    dueDate: addDays(today(), -1),
  });
  s.payables.create({ description: "Aluguel", category: "aluguel", amountCents: 400000, dueDate: addDays(today(), 5) });

  assert.equal(vencida.overdue, true);
  assert.deepEqual(
    s.payables.list({ status: "vencida" }).map((p) => p.description),
    ["Gás"],
  );

  const paga = s.payables.pay(vencida.id);
  assert.equal(paga.status, "paga");
  assert.equal(paga.overdue, false);
  assert.throws(() => s.payables.pay(vencida.id), /paga/);
});

test("contas a receber manuais e recebimento", () => {
  const { s } = setup();
  const r = s.receivables.create({
    description: "Encomenda festa",
    paymentMethod: "pix",
    amountCents: 120000,
    dueDate: addDays(today(), 3),
    customerName: "Carlos",
  });
  assert.equal(r.status, "pendente");
  assert.equal(s.receivables.receive(r.id).status, "recebida");
  const dono = s.users.setup({ name: "Dono", username: "dono", password: "senha123" });
  assert.throws(() => s.receivables.cancel(r.id, { reason: "engano" }, dono), /recebida/);
  // fiado lançado à mão também exige o nome do cliente
  const fiado = { description: "Encomenda", paymentMethod: "fiado", amountCents: 5000, dueDate: addDays(today(), 10) };
  assert.throws(() => s.receivables.create(fiado), /nome do cliente/);
  assert.equal(s.receivables.create({ ...fiado, customerName: "Dona Lúcia" }).customerName, "Dona Lúcia");
});
