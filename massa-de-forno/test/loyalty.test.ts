import { test } from "node:test";
import assert from "node:assert/strict";
import { deliver, setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";

function withProgram() {
  const ctx = setup();
  const { s, refrigerante } = ctx;
  assert.throws(() => s.loyalty.updateSettings({ active: true }), /produto-prêmio/);
  s.loyalty.updateSettings({
    active: true,
    stampsRequired: 3,
    minPurchaseCents: 3000,
    rewardProductId: refrigerante.id,
    rewardValidDays: 30,
  });
  const ana = s.customers.create({ name: "Ana", phone: "11999990000", loyaltyConsent: true });
  const beto = s.customers.create({ name: "Beto", phone: "11988887777", loyaltyConsent: true });
  return { ...ctx, ana, beto };
}

/** Compra de balcão paga em Pix. */
function buy(s: ReturnType<typeof setup>["s"], customerId: number | undefined, productId: number) {
  const o = s.orders.create({ type: "balcao", customerId, customerName: "Cliente", items: [{ productId }] });
  return s.orders.close(o.id, { payments: [{ method: "pix", amountCents: o.totals.totalCents }] });
}

test("fidelidade: carimbo por compra mínima e prêmio ao completar o cartão", () => {
  const { s, ana, lasanha, refrigerante } = withProgram();
  buy(s, ana.id, lasanha.id);
  buy(s, ana.id, refrigerante.id); // R$ 7,00 < mínimo: não ganha carimbo
  buy(s, undefined, lasanha.id); // sem cliente identificado: não ganha
  assert.equal(s.loyalty.card(ana.id).stamps, 1);
  assert.equal(s.loyalty.card(ana.id).stampsToNextReward, 2);

  assert.equal(buy(s, ana.id, lasanha.id).loyaltyReward, null);
  const { loyaltyReward } = buy(s, ana.id, lasanha.id);
  assert.equal(loyaltyReward?.productName, "Refrigerante");
  assert.equal(loyaltyReward?.expiresAt, addDays(today(), 30));

  const card = s.loyalty.card(ana.id);
  assert.equal(card.stamps, 0); // começou um cartão novo
  assert.equal(card.totalStamps, 3);
  assert.deepEqual(
    card.availableRewards.map((r) => r.id),
    [loyaltyReward!.id],
  );
});

test("fidelidade: resgate a preço zero, só pelo dono do prêmio, e volta se o item sair do pedido", () => {
  const { s, ana, beto, lasanha } = withProgram();
  for (let i = 0; i < 3; i++) buy(s, ana.id, lasanha.id);
  const reward = s.loyalty.card(ana.id).availableRewards[0]!;

  const semCliente = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.redeemReward(semCliente.id, reward.id), /Identifique o cliente/);
  const doBeto = s.orders.create({ type: "balcao", customerId: beto.id, items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.redeemReward(doBeto.id, reward.id), /outro cliente/);

  const pedido = s.orders.create({ type: "balcao", customerId: ana.id, items: [{ productId: lasanha.id }] });
  let o = s.orders.redeemReward(pedido.id, reward.id);
  const premio = o.items.find((i) => i.notes === "Prêmio fidelidade")!;
  assert.equal(premio.unitPriceCents, 0);
  assert.equal(o.totals.totalCents, 5000);
  assert.equal(s.loyalty.getReward(reward.id).status, "resgatado");
  assert.throws(() => s.orders.redeemReward(pedido.id, reward.id), /já foi resgatado/);

  // tirou o item: o prêmio volta
  s.orders.removeItem(pedido.id, premio.id);
  assert.equal(s.loyalty.getReward(reward.id).status, "disponivel");
  o = s.orders.redeemReward(pedido.id, reward.id);
  // pedido cancelado: o prêmio volta também
  s.orders.cancel(pedido.id, { reason: "Desistiu" });
  assert.equal(s.loyalty.card(ana.id).availableRewards.length, 1);
});

test("fidelidade: conta de mesa com cliente ganha carimbo e pode resgatar na mesa; prêmio vencido não vale", () => {
  const { s, db, ana, mesa1, lasanha } = withProgram();
  s.loyalty.updateSettings({ stampsRequired: 2 });
  for (let i = 0; i < 2; i++) {
    s.bills.open(mesa1.id, { customerId: ana.id });
    const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
    deliver(s, o.id);
    const { loyaltyReward } = s.bills.close(o.billId!, { payments: [{ method: "pix", amountCents: 5500 }] });
    assert.equal(loyaltyReward === null, i === 0);
  }
  const reward = s.loyalty.card(ana.id).availableRewards[0]!;

  // na mesa, o cliente pode estar só na conta (o pedido não precisa repetir)
  s.bills.open(mesa1.id, { customerId: ana.id });
  const o = s.orders.create({ type: "mesa", tableId: mesa1.id, items: [{ productId: lasanha.id }] });
  assert.equal(s.orders.redeemReward(o.id, reward.id).items.length, 2);

  // um prêmio vencido não pode ser resgatado
  s.orders.removeItem(o.id, s.orders.get(o.id).items[1]!.id);
  db.prepare("UPDATE loyalty_rewards SET expires_at = ? WHERE id = ?").run(addDays(today(), -1), reward.id);
  assert.equal(s.loyalty.card(ana.id).availableRewards.length, 0);
  assert.throws(() => s.orders.redeemReward(o.id, reward.id), /venceu/);
});

test("fidelidade: pedido só com o prêmio fecha sem pagamento", () => {
  const { s, ana, lasanha } = withProgram();
  for (let i = 0; i < 3; i++) buy(s, ana.id, lasanha.id);
  const reward = s.loyalty.card(ana.id).availableRewards[0]!;
  const o = s.orders.create({ type: "balcao", customerId: ana.id, items: [] });
  assert.throws(() => s.orders.close(o.id, {}), /sem itens/);
  s.orders.redeemReward(o.id, reward.id);
  const { order, receivables } = s.orders.close(o.id, {});
  assert.equal(order.status, "fechado");
  assert.equal(receivables.length, 0);
  assert.equal(s.loyalty.getReward(reward.id).status, "resgatado");
  // com valor a pagar, continua exigindo o pagamento
  const outro = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] });
  assert.throws(() => s.orders.close(outro.id, {}), /Pagamentos somam 0/);
});
