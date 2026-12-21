import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";
import { addMonths, dueDateIn } from "../src/modules/payables/recurring.service.js";

function paidBalcao(s: ReturnType<typeof setup>["s"], productId: number, payments: { method: string; amountCents: number }[]) {
  const o = s.orders.create({ type: "balcao", customerName: "Cliente", items: [{ productId }] });
  return s.orders.close(o.id, { payments });
}

test("formas de pagamento: taxa, valor líquido, prazo e forma personalizada", () => {
  const { s, lasanha } = setup();
  const { receivables } = paidBalcao(s, lasanha.id, [
    { method: "cartao_credito", amountCents: 3000 },
    { method: "pix", amountCents: 2000 },
  ]);
  const credito = receivables.find((r) => r.paymentMethod === "cartao_credito")!;
  assert.equal(credito.feeCents, 105); // 3,5% de R$ 30,00
  assert.equal(credito.netCents, 2895);
  assert.equal(credito.status, "pendente");
  assert.equal(credito.dueDate, addDays(today(), 30));
  const pix = receivables.find((r) => r.paymentMethod === "pix")!;
  assert.equal(pix.status, "recebida");
  assert.equal(pix.feeCents, 0);

  s.paymentMethods.create({ code: "vale_refeicao", name: "Vale-refeição", feePercent: 6, settlementDays: 30 });
  const vr = paidBalcao(s, lasanha.id, [{ method: "vale_refeicao", amountCents: 5000 }]).receivables[0]!;
  assert.equal(vr.netCents, 4700);

  s.paymentMethods.update("vale_refeicao", { active: false });
  assert.throws(() => paidBalcao(s, lasanha.id, [{ method: "vale_refeicao", amountCents: 5000 }]), /desativada/);
  assert.throws(() => paidBalcao(s, lasanha.id, [{ method: "bitcoin", amountCents: 5000 }]), /não existe/);
  assert.throws(() => s.paymentMethods.create({ code: "Pix Novo", name: "x" }), /minúsculas/);
});

test("caixa: sem caixa aberto não há pagamento; só um caixa aberto por vez", () => {
  const { s, lasanha } = setup(); // o setup abre um caixa
  assert.throws(() => s.cash.open({ openingCents: 0 }), /Já existe um caixa aberto/);
  s.cash.close({ countedCents: 10000 });
  assert.throws(() => paidBalcao(s, lasanha.id, [{ method: "dinheiro", amountCents: 5000 }]), /caixa está fechado/);
  assert.equal(s.receivables.list().length, 0); // nada foi gravado pela metade
});

test("caixa: vendas, sangria, suprimento, fiado quitado e fechamento com diferença", () => {
  const { s, lasanha } = setup(); // troco inicial R$ 100,00
  paidBalcao(s, lasanha.id, [
    { method: "dinheiro", amountCents: 3000 },
    { method: "cartao_debito", amountCents: 2000 },
  ]);
  const fiado = paidBalcao(s, lasanha.id, [{ method: "fiado", amountCents: 5000 }]).receivables[0]!;
  assert.equal(fiado.status, "pendente");

  s.cash.deposit({ amountCents: 5000, description: "Reforço de troco" });
  assert.throws(() => s.cash.withdraw({ amountCents: 999999, description: "Cofre" }), /maior que o dinheiro/);
  s.cash.withdraw({ amountCents: 8000, description: "Cofre" });

  // o cliente volta e quita o fiado em dinheiro: entra no caixa como recebimento
  const quitado = s.receivables.receive(fiado.id, { paymentMethod: "dinheiro" });
  assert.equal(quitado.status, "recebida");
  assert.equal(quitado.paymentMethod, "dinheiro");
  assert.throws(() => s.receivables.receive(fiado.id), /recebida/);

  const current = s.cash.current()!;
  assert.deepEqual(current.totals.byPaymentMethod, { dinheiro: 3000 + 5000, cartao_debito: 2000, fiado: 5000 });
  assert.equal(current.totals.salesCents, 10000);
  assert.equal(current.totals.receiptsCents, 5000);
  // 100 de troco + 30 venda + 50 fiado quitado + 50 suprimento - 80 sangria
  assert.equal(current.totals.expectedCashCents, 10000 + 3000 + 5000 + 5000 - 8000);

  const closed = s.cash.close({ countedCents: 14900, notes: "faltou R$ 1" });
  assert.equal(closed.status, "fechado");
  assert.equal(closed.totals.differenceCents, -100);
  assert.equal(s.cash.current(), null);
  assert.throws(() => s.cash.withdraw({ amountCents: 100, description: "x" }), /caixa está fechado/);
});

test("contas recorrentes: geram uma conta por mês, sem duplicar, respeitando fim de mês e período", () => {
  const { s } = setup();
  assert.equal(addMonths("2026-12", 2), "2027-02");
  assert.equal(dueDateIn("2027-02", 31), "2027-02-28");
  assert.equal(dueDateIn("2028-02", 30), "2028-02-29");

  const aluguel = s.recurringPayables.create({
    description: "Aluguel",
    category: "aluguel",
    amountCents: 450000,
    dayOfMonth: 31,
    startMonth: "2027-01",
  });
  s.recurringPayables.create({
    description: "Parcela do forno",
    category: "manutencao",
    amountCents: 80000,
    dayOfMonth: 10,
    startMonth: "2027-01",
    endMonth: "2027-02",
  });

  const created = s.recurringPayables.generate({ month: "2027-01", months: 3 });
  assert.deepEqual(
    created.map((p) => [p.description, p.dueDate]),
    [
      ["Parcela do forno (01/2027)", "2027-01-10"],
      ["Aluguel (01/2027)", "2027-01-31"],
      ["Parcela do forno (02/2027)", "2027-02-10"],
      ["Aluguel (02/2027)", "2027-02-28"],
      ["Aluguel (03/2027)", "2027-03-31"],
    ],
  );
  assert.equal(created[1]!.recurringId, aluguel.id);
  assert.equal(created[1]!.referenceMonth, "2027-01");
  // rodar de novo não duplica
  assert.equal(s.recurringPayables.generate({ month: "2027-01", months: 3 }).length, 0);
  assert.equal(s.recurringPayables.get(aluguel.id).lastGeneratedMonth, "2027-03");

  // reajuste vale para os próximos meses; os já gerados não mudam
  s.recurringPayables.update(aluguel.id, { amountCents: 480000 });
  const abril = s.recurringPayables.generate({ month: "2027-04" });
  assert.deepEqual(
    abril.map((p) => p.amountCents),
    [480000],
  );
  assert.equal(created[1]!.amountCents, 450000);

  // desativado não gera mais
  s.recurringPayables.update(aluguel.id, { active: false });
  assert.equal(s.recurringPayables.generate({ month: "2027-05" }).length, 0);
});
