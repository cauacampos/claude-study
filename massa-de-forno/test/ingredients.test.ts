import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";

test("entrada soma, saída subtrai e ajuste define o valor contado", () => {
  const { s, massa } = setup();
  s.ingredients.addMovement(massa.id, { type: "entrada", quantity: 5, costPerUnitCents: 1100 });
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 15);
  assert.equal(s.ingredients.get(massa.id).costPerUnitCents, 1100);

  s.ingredients.addMovement(massa.id, { type: "saida", quantity: 3, reason: "Vencido" });
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 12);

  const { movement } = s.ingredients.addMovement(massa.id, { type: "ajuste", quantity: 11.5 });
  assert.equal(movement.quantity, -0.5);
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 11.5);

  // estoque inicial + entrada + saída + ajuste
  assert.equal(s.ingredients.listMovements(massa.id).length, 4);
});

test("saída maior que o estoque é bloqueada", () => {
  const { s, queijo } = setup();
  assert.throws(() => s.ingredients.addMovement(queijo.id, { type: "saida", quantity: 50 }), /Estoque insuficiente/);
});

test("filtro de estoque baixo", () => {
  const { s, refri } = setup();
  assert.equal(s.ingredients.list({ lowStock: true }).length, 0);
  s.ingredients.addMovement(refri.id, { type: "saida", quantity: 6 });
  assert.deepEqual(
    s.ingredients.list({ lowStock: true }).map((i) => i.name),
    ["Refri"],
  );
});
