import { test } from "node:test";
import assert from "node:assert/strict";
import { startApi } from "./http-helpers.js";

test("cardápio público: abre sem login e não mostra custo, ficha técnica nem inativos", async () => {
  const api = await startApi();
  try {
    const p = api.services.products;
    const refri = p.create({ name: "Refri", category: "bebidas", priceCents: 700 });
    const suco = p.create({ name: "Suco", category: "bebidas", priceCents: 1200 });
    const velho = p.create({ name: "Prato antigo", category: "massas", priceCents: 3000 });
    p.update(velho.id, { active: false });
    p.create({
      name: "Combo",
      category: "combos",
      kind: "combo",
      priceCents: 5000,
      comboGroups: [{ name: "Bebida", options: [{ productId: refri.id }, { productId: suco.id, extraPriceCents: 300 }] }],
    });
    p.update(suco.id, { active: false });
    // combo cuja única opção saiu do cardápio: não dá para pedir, então não aparece
    const sobremesa = p.create({ name: "Pudim", category: "sobremesas", priceCents: 900 });
    p.create({
      name: "Combo doce",
      category: "combos",
      kind: "combo",
      priceCents: 4000,
      comboGroups: [{ name: "Sobremesa", options: [{ productId: sobremesa.id }] }],
    });
    p.update(sobremesa.id, { active: false });
    // "escolha 2" com uma só opção à venda continua pedível (2x a mesma opção)
    p.create({
      name: "Dois refris",
      category: "combos",
      kind: "combo",
      priceCents: 1200,
      comboGroups: [{ name: "Bebidas", chooseQuantity: 2, options: [{ productId: refri.id }, { productId: suco.id }] }],
    });

    const res = await api.call("GET", "/public/menu");
    assert.equal(res.status, 200);
    const names = res.body.map((x: { name: string }) => x.name);
    assert.ok(!names.includes("Prato antigo"));
    assert.ok(!names.includes("Suco"));
    assert.ok(!names.includes("Combo doce"));
    assert.ok(names.includes("Dois refris"));
    const combo = res.body.find((x: { name: string }) => x.name === "Combo");
    assert.deepEqual(combo.comboGroups, [
      { id: combo.comboGroups[0].id, name: "Bebida", chooseQuantity: 1, options: [{ productId: refri.id, name: "Refri", extraPriceCents: 0 }] },
    ]);
    // só os campos públicos: nada de custo, margem, ficha técnica ou setor
    for (const item of res.body) {
      assert.deepEqual(Object.keys(item).sort(), ["category", "comboGroups", "description", "id", "kind", "name", "priceCents"]);
    }

    // o resto da API continua fechado
    assert.equal((await api.call("GET", "/products")).status, 401);
  } finally {
    api.close();
  }
});
