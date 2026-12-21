import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { openDatabase } from "../src/db/connection.js";
import { createApp } from "../src/app.js";

test("API HTTP: cria insumo, valida dados e trata 404", async () => {
  const { app } = createApp(openDatabase(":memory:"));
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  try {
    const post = (path: string, body: unknown) =>
      fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const created = await post("/ingredients", { name: "Farinha", unit: "kg", stockQuantity: 3 });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).stockQuantity, 3);

    const invalid = await post("/ingredients", { name: "", unit: "tonelada" });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, "Dados inválidos");

    const missing = await fetch(base + "/orders/999");
    assert.equal(missing.status, 404);

    const conflict = await post("/ingredients", { name: "Farinha", unit: "kg" });
    assert.equal(conflict.status, 409);
  } finally {
    server.close();
  }
});
