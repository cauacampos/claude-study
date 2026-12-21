import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { addDays, today } from "../src/shared/dates.js";

test("conversão de unidades: kg<->g automático e unidades de compra cadastradas", () => {
  const { s, queijo, refri } = setup();
  s.ingredients.setUnits(queijo.id, [{ name: "Caixa", factor: 5 }]);
  assert.equal(s.ingredients.unitFactor(queijo.id, "g"), 0.001);
  assert.equal(s.ingredients.toStockQuantity(queijo.id, 2, "caixa"), 10);

  // saída de 500 g de um insumo controlado em kg
  s.ingredients.addMovement(queijo.id, { type: "saida", quantity: 500, unit: "g" });
  assert.equal(s.ingredients.get(queijo.id).stockQuantity, 4.5);

  // entrada de 1 caixa a R$ 200,00 -> custo por kg = R$ 40,00
  s.ingredients.addMovement(queijo.id, { type: "entrada", quantity: 1, unit: "caixa", costPerUnitCents: 20000 });
  assert.equal(s.ingredients.get(queijo.id).stockQuantity, 9.5);
  assert.equal(s.ingredients.get(queijo.id).costPerUnitCents, 4000);

  assert.throws(() => s.ingredients.unitFactor(refri.id, "caixa"), /não cadastrada/);
  assert.throws(() => s.ingredients.setUnits(queijo.id, [{ name: "g", factor: 1 }]), /automaticamente/);
  // trocar kg por g depois de ter histórico bagunçaria o saldo
  assert.throws(() => s.ingredients.update(queijo.id, { unit: "g" }), /movimentações/);
});

test("lotes: consumo tira primeiro do que vence antes; vencidos aparecem e podem ser descartados", () => {
  const { s, massa } = setup(); // 10 kg de estoque inicial, sem validade
  s.ingredients.addMovement(massa.id, { type: "entrada", quantity: 3, expiresAt: addDays(today(), 20), batchCode: "L-B" });
  s.ingredients.addMovement(massa.id, { type: "entrada", quantity: 2, expiresAt: addDays(today(), 2), batchCode: "L-A" });

  s.ingredients.addMovement(massa.id, { type: "saida", quantity: 2.5, reason: "Quebra" });
  const batches = s.ingredients.listBatches(massa.id);
  // L-A (vence em 2 dias) acabou; L-B perdeu 0,5; o lote sem validade ficou intacto
  assert.deepEqual(
    batches.map((b) => [b.code, b.remaining]),
    [
      ["L-B", 2.5],
      [null, 10],
    ],
  );
  assert.equal(s.ingredients.get(massa.id).nextExpiry, addDays(today(), 20));

  // um lote já vencido
  const vencido = s.ingredients.receive(massa.id, {
    quantity: 1,
    unitCostCents: 1000,
    expiresAt: addDays(today(), -1),
    batchCode: "L-V",
    reason: "teste",
  });
  assert.ok(vencido);
  const expiring = s.ingredients.expiring(7);
  assert.deepEqual(
    expiring.map((b) => [b.code, b.expired]),
    [["L-V", true]],
  );
  const stockBefore = s.ingredients.get(massa.id).stockQuantity;
  const discarded = s.ingredients.discardBatch(expiring[0]!.id);
  assert.equal(discarded.remaining, 0);
  assert.equal(s.ingredients.get(massa.id).stockQuantity, stockBefore - 1);
  assert.match(s.ingredients.listMovements(massa.id)[0]!.reason!, /vencido/);
  assert.throws(() => s.ingredients.discardBatch(expiring[0]!.id), /não tem saldo/);
});

test("pedido de compra: enviar, receber com conferência, lote, custo e conta a pagar", () => {
  const { s, queijo, refri } = setup();
  const laticinios = s.suppliers.create({ name: "Laticínios Serra", paymentTermDays: 14, leadTimeDays: 2 });
  s.ingredients.setUnits(queijo.id, [{ name: "caixa", factor: 5 }]);
  s.ingredients.setUnits(refri.id, [{ name: "fardo", factor: 12 }]);
  s.ingredients.update(refri.id, { purchaseUnit: "fardo" });

  const po = s.purchases.create({
    supplierId: laticinios.id,
    items: [
      { ingredientId: queijo.id, quantity: 2, unit: "caixa", unitPriceCents: 21000 },
      { ingredientId: refri.id, quantity: 3 }, // unidade de compra padrão (fardo); preço = custo atual x 12
    ],
  });
  assert.equal(po.items[1]!.unit, "fardo");
  assert.equal(po.items[1]!.unitPriceCents, 3600);
  assert.equal(po.items[0]!.stockQuantity, 10);
  assert.equal(po.totalCents, 2 * 21000 + 3 * 3600);

  const sent = s.purchases.send(po.id);
  assert.equal(sent.status, "enviado");
  assert.equal(sent.expectedDate, addDays(today(), 2));
  assert.match(s.purchases.message(po.id), /- 2 caixa de Queijo/);
  assert.throws(() => s.purchases.update(po.id, { items: [{ ingredientId: queijo.id, quantity: 1 }] }), /itens não podem mudar/);

  // veio só 1 caixa de queijo, mais cara, com validade; o refrigerante veio como pedido
  const received = s.purchases.receive(po.id, {
    invoiceNumber: "12345",
    items: [{ itemId: po.items[0]!.id, quantity: 1, unitPriceCents: 22500, expiresAt: addDays(today(), 30), batchCode: "QJ9" }],
  });
  assert.equal(received.status, "recebido");
  assert.equal(received.receivedTotalCents, 22500 + 3 * 3600);

  const q = s.ingredients.get(queijo.id);
  assert.equal(q.stockQuantity, 5 + 5);
  assert.equal(q.costPerUnitCents, 4500); // R$ 225,00 / 5 kg
  assert.equal(s.ingredients.get(refri.id).stockQuantity, 10 + 36);
  const lot = s.ingredients.listBatches(queijo.id).find((b) => b.code === "QJ9");
  assert.equal(lot?.purchaseOrderId, po.id);
  assert.equal(lot?.remaining, 5);

  const payable = s.payables.get(received.payableId!);
  assert.equal(payable.amountCents, 22500 + 3 * 3600);
  assert.equal(payable.dueDate, addDays(today(), 14));
  assert.equal(payable.supplier, "Laticínios Serra");
  assert.equal(payable.purchaseOrderId, po.id);
  assert.match(payable.description, /NF 12345/);

  assert.deepEqual(
    s.suppliers.prices(laticinios.id).map((p) => [p.ingredientName, p.unitPriceCents]),
    [
      ["Queijo", 4500],
      ["Refri", 300],
    ],
  );
  assert.throws(() => s.purchases.cancel(po.id, { reason: "x" }), /já recebido/);
  assert.throws(() => s.purchases.receive(po.id), /recebido/);
});

test("recebimento sem nada é recusado; pedido não recebido pode ser cancelado", () => {
  const { s, massa } = setup();
  const f = s.suppliers.create({ name: "Atacadão" });
  const po = s.purchases.create({ supplierId: f.id, items: [{ ingredientId: massa.id, quantity: 5 }] });
  assert.throws(
    () => s.purchases.receive(po.id, { items: [{ itemId: po.items[0]!.id, quantity: 0 }] }),
    /Nada foi recebido/,
  );
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 10); // nada entrou
  assert.equal(s.purchases.cancel(po.id, { reason: "Fornecedor sem estoque" }).status, "cancelado");
});

test("lista de compras: repõe até o estoque ideal, desconta o que está a caminho e gera rascunhos", () => {
  const { s, massa, queijo, refri } = setup();
  const atacado = s.suppliers.create({ name: "Atacado Bom Preço" });
  s.ingredients.setUnits(refri.id, [{ name: "fardo", factor: 12 }]);
  s.ingredients.update(refri.id, { maxStock: 48, preferredSupplierId: atacado.id, purchaseUnit: "fardo" });
  s.ingredients.update(massa.id, { preferredSupplierId: atacado.id });

  // Refri: 10 un, mínimo 5 -> fora da lista. Depois de vender 6, fica 4 (abaixo do mínimo).
  assert.equal(s.purchases.shoppingList().groups.length, 0);
  s.ingredients.addMovement(refri.id, { type: "saida", quantity: 6 });
  // Massa: 10 kg, mínimo 2 -> ajusta para 1,5 kg (sem estoque ideal: repõe até 2 x mínimo = 4 kg)
  s.ingredients.addMovement(massa.id, { type: "ajuste", quantity: 1.5 });
  // Queijo sem fornecedor preferido: 5 kg, mínimo 1 -> ajusta para 1 kg
  s.ingredients.addMovement(queijo.id, { type: "ajuste", quantity: 1 });

  const list = s.purchases.shoppingList();
  assert.deepEqual(
    list.groups.map((g) => [g.supplierName, g.items.map((i) => [i.ingredientName, i.suggestedQuantity, i.purchaseUnit])]),
    [
      [
        "Atacado Bom Preço",
        [
          ["Massa", 3, "kg"], // precisa 2,5 kg -> arredonda para 3
          ["Refri", 4, "fardo"], // precisa 44 un -> 3,67 fardos -> 4
        ],
      ],
      [null, [["Queijo", 1, "kg"]]],
    ],
  );
  assert.equal(list.groups[0]!.estimatedTotalCents, 3 * 1000 + 48 * 300);

  const { created, withoutSupplier } = s.purchases.generateFromShoppingList();
  assert.equal(created.length, 1);
  assert.equal(created[0]!.status, "rascunho");
  assert.deepEqual(
    withoutSupplier.map((i) => i.ingredientName),
    ["Queijo"],
  );
  // o rascunho conta como "a caminho": rodar de novo não duplica
  assert.equal(s.purchases.generateFromShoppingList().created.length, 0);
  const again = s.purchases.shoppingList();
  assert.deepEqual(
    again.groups.map((g) => g.supplierName),
    [null],
  );
});

test("lotes: entrada depois de estoque negativo só cria lote com o que sobrou", () => {
  const { s, massa, lasanha } = setup(); // 10 kg num lote sem validade
  // vendeu mais do que tinha: 60 lasanhas x 0,2 kg = 12 kg -> estoque -2
  const o = s.orders.create({ type: "balcao", items: [{ productId: lasanha.id, quantity: 60 }] });
  s.orders.send(o.id);
  assert.equal(s.ingredients.get(massa.id).stockQuantity, -2);

  s.ingredients.addMovement(massa.id, { type: "entrada", quantity: 10, expiresAt: addDays(today(), 5), batchCode: "N1" });
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 8);
  const lot = s.ingredients.listBatches(massa.id).find((b) => b.code === "N1")!;
  assert.equal(lot.quantity, 10);
  assert.equal(lot.remaining, 8); // 2 kg cobriram o que já tinha sido consumido

  // descartar o lote zera o estoque, sem deixar negativo
  s.ingredients.discardBatch(lot.id);
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 0);
});
