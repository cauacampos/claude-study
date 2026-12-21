/**
 * Popula o banco com dados de exemplo do Massa de Forno.
 * Uso: npm run seed   (apaga e recria o arquivo do banco)
 */
import { rmSync } from "node:fs";
import { openDatabase, transaction } from "./connection.js";
import { createServices } from "../services.js";
import { addDays, today } from "../shared/dates.js";

const DB_PATH = process.env.DB_PATH ?? "data/massa-de-forno.db";
rmSync(DB_PATH, { force: true });
const db = openDatabase(DB_PATH);
const s = createServices(db);

// Usuários de exemplo (SÓ PARA DESENVOLVIMENTO — troque as senhas em uso real).
const SEED_PASSWORD = "massa123";

transaction(db, () => {
  const dono = s.users.setup({ name: "Dono", username: "dono", password: SEED_PASSWORD, role: "dono" });
  s.users.create({ name: "Gerente", username: "gerente", password: SEED_PASSWORD, role: "gerente" }, dono);
  s.users.create({ name: "Caixa", username: "caixa", password: SEED_PASSWORD, role: "caixa" }, dono);
  s.users.create({ name: "Garçom João", username: "joao", password: SEED_PASSWORD, role: "garcom" }, dono);
  s.users.create({ name: "Cozinha", username: "cozinha", password: SEED_PASSWORD, role: "cozinha" }, dono);

  // Insumos: [nome, unidade, estoque, mínimo, custo por unidade em centavos]
  const ingredientData = [
    ["Farinha de trigo", "kg", 25, 10, 550],
    ["Ovo", "un", 120, 60, 80],
    ["Massa de lasanha", "kg", 8, 3, 1800],
    ["Queijo muçarela", "kg", 10, 4, 4500],
    ["Presunto", "kg", 5, 2, 3800],
    ["Carne moída", "kg", 12, 5, 4200],
    ["Molho de tomate", "l", 15, 5, 900],
    ["Molho branco", "l", 6, 3, 1500],
    ["Frango desfiado", "kg", 6, 3, 2800],
    ["Queijo parmesão", "kg", 2, 1, 9000],
    ["Refrigerante lata", "un", 48, 24, 350],
    ["Suco natural (polpa)", "kg", 4, 2, 2000],
  ] as const;
  const ing: Record<string, number> = {};
  for (const [name, unit, stockQuantity, minStock, costPerUnitCents] of ingredientData) {
    ing[name] = s.ingredients.create({ name, unit, stockQuantity, minStock, costPerUnitCents }).id;
  }
  const i = (name: string) => ing[name]!;

  const bolonhesa = s.products.create({
    name: "Lasanha à Bolonhesa",
    category: "massas",
    priceCents: 4890,
    recipe: [
      { ingredientId: i("Massa de lasanha"), quantity: 0.15 },
      { ingredientId: i("Carne moída"), quantity: 0.15 },
      { ingredientId: i("Molho de tomate"), quantity: 0.2 },
      { ingredientId: i("Queijo muçarela"), quantity: 0.1 },
      { ingredientId: i("Queijo parmesão"), quantity: 0.02 },
    ],
  });
  const frango = s.products.create({
    name: "Lasanha de Frango",
    category: "massas",
    priceCents: 4590,
    recipe: [
      { ingredientId: i("Massa de lasanha"), quantity: 0.15 },
      { ingredientId: i("Frango desfiado"), quantity: 0.15 },
      { ingredientId: i("Molho branco"), quantity: 0.2 },
      { ingredientId: i("Queijo muçarela"), quantity: 0.1 },
    ],
  });
  s.products.create({
    name: "Lasanha Presunto e Queijo",
    category: "massas",
    priceCents: 4290,
    recipe: [
      { ingredientId: i("Massa de lasanha"), quantity: 0.15 },
      { ingredientId: i("Presunto"), quantity: 0.1 },
      { ingredientId: i("Queijo muçarela"), quantity: 0.15 },
      { ingredientId: i("Molho branco"), quantity: 0.2 },
    ],
  });
  const refri = s.products.create({
    name: "Refrigerante Lata",
    category: "bebidas",
    sector: "bar",
    priceCents: 700,
    recipe: [{ ingredientId: i("Refrigerante lata"), quantity: 1 }],
  });
  const suco = s.products.create({
    name: "Suco Natural 500ml",
    category: "bebidas",
    sector: "bar",
    priceCents: 1200,
    recipe: [{ ingredientId: i("Suco natural (polpa)"), quantity: 0.1 }],
  });

  // Combo com escolhas: 1 lasanha (bolonhesa ou frango) + 1 bebida (suco tem acréscimo de R$ 3)
  s.products.create({
    name: "Combo Executivo",
    category: "combos",
    kind: "combo",
    priceCents: 5490,
    comboGroups: [
      { name: "Lasanha", options: [{ productId: bolonhesa.id }, { productId: frango.id }] },
      { name: "Bebida", options: [{ productId: refri.id }, { productId: suco.id, extraPriceCents: 300 }] },
    ],
  });

  s.customers.create({ name: "Ana Souza", phone: "11999990000", address: "Rua das Flores, 10", addressNotes: "apto 12" });
  s.customers.create({ name: "Carlos Lima", phone: "11988887777", address: "Av. Brasil, 500" });

  for (let n = 1; n <= 8; n++) s.tables.create({ number: n, seats: n <= 4 ? 4 : 2 });

  const t = today();
  s.payables.create({ description: "Aluguel do salão", category: "aluguel", amountCents: 450000, dueDate: addDays(t, 10) });
  s.payables.create({ description: "Conta de energia", category: "energia", amountCents: 89000, dueDate: addDays(t, 5) });
  s.payables.create({
    description: "Compra de queijos",
    supplier: "Laticínios Serra",
    category: "fornecedor",
    amountCents: 62000,
    dueDate: addDays(t, -2), // já vencida, para ver o filtro "vencida"
  });
});

console.log(`Banco populado em ${DB_PATH}`);
console.log(`Usuários: dono, gerente, caixa, joao (garçom), cozinha — senha "${SEED_PASSWORD}"`);
db.close();
