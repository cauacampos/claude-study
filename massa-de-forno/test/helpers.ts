import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/services.js";

/** Banco em memória com um cenário mínimo: 2 insumos, 1 prato, 1 bebida e 2 mesas. */
export function setup() {
  const db = openDatabase(":memory:");
  const s = createServices(db);
  const massa = s.ingredients.create({ name: "Massa", unit: "kg", stockQuantity: 10, minStock: 2, costPerUnitCents: 1000 });
  const queijo = s.ingredients.create({ name: "Queijo", unit: "kg", stockQuantity: 5, minStock: 1, costPerUnitCents: 4000 });
  const refri = s.ingredients.create({ name: "Refri", unit: "un", stockQuantity: 10, minStock: 5, costPerUnitCents: 300 });
  const lasanha = s.products.create({
    name: "Lasanha",
    category: "massas",
    priceCents: 5000,
    recipe: [
      { ingredientId: massa.id, quantity: 0.2 },
      { ingredientId: queijo.id, quantity: 0.1 },
    ],
  });
  const refrigerante = s.products.create({
    name: "Refrigerante",
    category: "bebidas",
    priceCents: 700,
    recipe: [{ ingredientId: refri.id, quantity: 1 }],
  });
  const mesa1 = s.tables.create({ number: 1, seats: 4 });
  const mesa2 = s.tables.create({ number: 2, seats: 2 });
  // Pagamentos só são aceitos com o caixa aberto
  s.cash.open({ openingCents: 10000 });
  return { db, s, massa, queijo, refri, lasanha, refrigerante, mesa1, mesa2 };
}

type Services = ReturnType<typeof createServices>;

/** Leva o pedido até "entregue": envia à cozinha (na fila) -> em preparo -> pronto -> entregue. */
export function deliver(s: Services, orderId: number) {
  s.orders.send(orderId);
  s.orders.advance(orderId);
  s.orders.advance(orderId);
  return s.orders.advance(orderId);
}
