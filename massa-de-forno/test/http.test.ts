import { test } from "node:test";
import assert from "node:assert/strict";
import { startApi } from "./http-helpers.js";

test("API HTTP: cria insumo, valida dados e trata 404/409", async () => {
  const api = await startApi();
  try {
    const dono = await api.as("dono");
    const created = await dono.post("/ingredients", { name: "Farinha", unit: "kg", stockQuantity: 3 });
    assert.equal(created.status, 201);
    assert.equal(created.body.stockQuantity, 3);

    const invalid = await dono.post("/ingredients", { name: "", unit: "tonelada" });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, "Dados inválidos");

    assert.equal((await dono.get("/orders/999")).status, 404);
    assert.equal((await dono.post("/ingredients", { name: "Farinha", unit: "kg" })).status, 409);
  } finally {
    api.close();
  }
});
