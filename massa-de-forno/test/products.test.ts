import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";

test("produto calcula custo (CMV) e margem pela ficha técnica", () => {
  const { lasanha } = setup();
  // 0.2 kg * 1000 + 0.1 kg * 4000 = 200 + 400 = 600 centavos
  assert.equal(lasanha.costCents, 600);
  assert.equal(lasanha.marginPercent, 88);
});

test("ficha técnica não aceita insumo inexistente nem repetido", () => {
  const { s, lasanha, massa } = setup();
  assert.throws(() => s.products.setRecipe(lasanha.id, { recipe: [{ ingredientId: 999, quantity: 1 }] }), /não encontrado/);
  assert.throws(
    () =>
      s.products.setRecipe(lasanha.id, {
        recipe: [
          { ingredientId: massa.id, quantity: 1 },
          { ingredientId: massa.id, quantity: 2 },
        ],
      }),
    /repetido/,
  );
});
