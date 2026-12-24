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

  const paga = s.payables.pay(vencida.id, { method: "pix" });
  assert.equal(paga.status, "paga");
  assert.equal(paga.overdue, false);
  assert.throws(() => s.payables.pay(vencida.id, { method: "pix" }), /paga/);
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

test("contas pagas: quitar guarda forma, quem, valor e data reais, comprovante e vai para a lista de pagas", () => {
  const { s } = setup(); // caixa aberto com R$ 100,00 de troco
  const dono = s.users.setup({ name: "Dono Teste", username: "dono", password: "senha-de-teste-123" });
  const luz = s.payables.create({ description: "Energia", category: "energia", amountCents: 50000, dueDate: addDays(today(), -3) });
  const agua = s.payables.create({ description: "Água", category: "agua", amountCents: 8000, dueDate: addDays(today(), 2) });
  const gas = s.payables.create({ description: "Gás", category: "gas", amountCents: 6000, dueDate: today() });

  // Forma é obrigatória; data no futuro não vale
  assert.throws(() => s.payables.pay(luz.id, {} as never, dono), /forma de pagamento/);
  assert.throws(() => s.payables.pay(luz.id, { method: "pix", paidDate: addDays(today(), 1) }, dono), /futuro/);

  // Pago com atraso, com multa, no Pix, informado um dia depois
  const pagaLuz = s.payables.pay(
    luz.id,
    { method: "pix", paidAmountCents: 51000, paidDate: addDays(today(), -1), reference: "E123PIX", notes: "multa de 2%" },
    dono,
  );
  assert.equal(pagaLuz.status, "paga");
  assert.deepEqual(
    { ...pagaLuz.payment, paidBy: undefined },
    {
      method: "pix",
      paidBy: undefined,
      paidByName: "Dono Teste",
      paidAmountCents: 51000,
      adjustmentCents: 1000,
      paidDate: addDays(today(), -1),
      daysLate: 2,
      reference: "E123PIX",
      notes: "multa de 2%",
      cashMovementId: null,
      cashSessionId: null,
    },
  );

  // Antecipado com desconto
  const pagaAgua = s.payables.pay(agua.id, { method: "boleto", paidAmountCents: 7500 }, dono);
  assert.equal(pagaAgua.payment!.adjustmentCents, -500);
  assert.equal(pagaAgua.payment!.daysLate, -2);

  // Dinheiro do caixa: sai da gaveta (não pode passar do que há nela)
  assert.throws(() => s.payables.pay(gas.id, { method: "dinheiro_caixa", paidAmountCents: 20000 }, dono), /maior que o dinheiro/);
  assert.equal(s.payables.get(gas.id).status, "pendente"); // nada mudou
  const pagaGas = s.payables.pay(gas.id, { method: "dinheiro_caixa" }, dono);
  const caixa = s.cash.current()!;
  assert.equal(pagaGas.payment!.cashSessionId, caixa.id);
  assert.equal(caixa.totals.withdrawalsCents, 6000);
  assert.equal(caixa.totals.expectedCashCents, 4000);
  // O caixa vê a gaveta: a descrição não leva o texto da conta (pode ter nome/salário)
  assert.equal(caixa.movements.find((m) => m.id === pagaGas.payment!.cashMovementId)!.description, `Pagamento de conta a pagar #${gas.id}`);

  // Lista de pagas: mais recente primeiro, filtro pela data real do pagamento
  assert.deepEqual(s.payables.list({ status: "paga" }).map((p) => p.description), ["Gás", "Água", "Energia"]);
  assert.deepEqual(s.payables.list({ status: "paga", paidFrom: today(), paidTo: today() }).map((p) => p.description), ["Gás", "Água"]);
  assert.equal(s.payables.list({ status: "pendente" }).length, 0);

  // Trilha: quem pagou, valor e forma (sem o comprovante nem a observação)
  const log = s.audit.list({ action: "pagavel.pagar" }).items;
  assert.equal(log.length, 3);
  assert.ok(log.every((e) => e.username === "dono"));
  assert.deepEqual(log.find((e) => e.entityId === luz.id)!.details, {
    amountCents: 50000,
    paidAmountCents: 51000,
    method: "pix",
    paidDate: addDays(today(), -1),
    category: "energia",
  });
  assert.equal(log.find((e) => e.entityId === gas.id)!.details!.cashMovementId, pagaGas.payment!.cashMovementId);
});

test("contas pagas: dinheiro do caixa exige caixa aberto", () => {
  const { s } = setup();
  s.cash.close({ countedCents: 10000 });
  const p = s.payables.create({ description: "Gás", category: "gas", amountCents: 6000, dueDate: today() });
  assert.throws(() => s.payables.pay(p.id, { method: "dinheiro_caixa" }), /caixa/i);
  assert.equal(s.payables.pay(p.id, { method: "dinheiro" }).payment!.cashMovementId, null);
});
