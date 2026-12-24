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
  const dono = s.users.setup({ name: "Dono", username: "dono", password: SEED_PASSWORD });
  s.users.create({ name: "Gerente", username: "gerente", password: SEED_PASSWORD, role: "gerente" }, dono);
  const caixa = s.users.create({ name: "Caixa", username: "caixa", password: SEED_PASSWORD, role: "caixa" }, dono);
  const joao = s.users.create({ name: "Garçom João", username: "joao", password: SEED_PASSWORD, role: "garcom" }, dono);
  s.users.create({ name: "Cozinha", username: "cozinha", password: SEED_PASSWORD, role: "cozinha" }, dono);

  // Insumos: [nome, unidade, estoque, mínimo, custo por unidade em centavos]
  const ingredientData = [
    ["Farinha de trigo", "kg", 25, 10, 550],
    ["Ovo", "un", 120, 60, 80],
    ["Massa de lasanha", "kg", 8, 3, 1800],
    ["Queijo muçarela", "kg", 10, 4, 4500],
    ["Presunto", "kg", 5, 2, 3800],
    ["Carne moída", "kg", 4, 5, 4200], // abaixo do mínimo: aparece na lista de compras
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

  // Fornecedores, unidades de compra e estoque ideal (usados pela lista de compras)
  const t = today();
  const laticinios = s.suppliers.create({
    name: "Laticínios Serra",
    contactName: "Marcos",
    phone: "11933334444",
    paymentTermDays: 14,
    leadTimeDays: 2,
  });
  const atacado = s.suppliers.create({ name: "Atacado Bom Preço", phone: "1132221100", paymentTermDays: 28, leadTimeDays: 1 });
  const bebidas = s.suppliers.create({ name: "Distribuidora de Bebidas Sol", paymentTermDays: 7, leadTimeDays: 3 });
  const purchaseSetup: [string, number, [string, number][], string | null, number][] = [
    // [insumo, fornecedor, unidades de compra, unidade de compra padrão, estoque ideal]
    ["Queijo muçarela", laticinios.id, [["caixa", 5]], "caixa", 15],
    ["Queijo parmesão", laticinios.id, [["peça", 1.5]], "peça", 4],
    ["Farinha de trigo", atacado.id, [["saco", 25]], "saco", 50],
    ["Ovo", atacado.id, [["bandeja", 30]], "bandeja", 180],
    ["Massa de lasanha", atacado.id, [], null, 12],
    ["Carne moída", atacado.id, [], null, 20],
    ["Molho de tomate", atacado.id, [["caixa", 12]], null, 24],
    ["Refrigerante lata", bebidas.id, [["fardo", 12]], "fardo", 96],
  ];
  for (const [name, supplierId, units, purchaseUnit, maxStock] of purchaseSetup) {
    s.ingredients.setUnits(i(name), units.map(([unitName, factor]) => ({ name: unitName, factor })));
    s.ingredients.update(i(name), { preferredSupplierId: supplierId, purchaseUnit, maxStock });
  }
  // Compra recebida, com lote e validade (gera conta a pagar para o Laticínios)
  const compra = s.purchases.create({
    supplierId: laticinios.id,
    items: [{ ingredientId: i("Queijo muçarela"), quantity: 1, unitPriceCents: 22500 }],
  });
  s.purchases.send(compra.id);
  s.purchases.receive(compra.id, {
    invoiceNumber: "4521",
    items: [{ itemId: compra.items[0]!.id, quantity: 1, expiresAt: addDays(t, 4), batchCode: "MZ-0423" }],
  });
  // Um lote de frango vencendo em 2 dias, para ver o alerta de validade
  s.ingredients.addMovement(i("Frango desfiado"), {
    type: "entrada",
    quantity: 2,
    expiresAt: addDays(t, 2),
    batchCode: "FR-77",
  });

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

  const ana = s.customers.create({
    name: "Ana Souza",
    phone: "11999990000",
    address: "Rua das Flores, 10",
    addressNotes: "apto 12",
    loyaltyConsent: true, // aceitou participar da fidelidade (consentimento registrado)
  });
  s.customers.create({ name: "Carlos Lima", phone: "11988887777", address: "Av. Brasil, 500" });

  // Aviso de privacidade: o contato fica vazio (a gestão configura na tela Privacidade).
  for (let n = 1; n <= 8; n++) s.tables.create({ number: n, seats: n <= 4 ? 4 : 2 });

  // Contas fixas do mês: modelos recorrentes que geram as contas a pagar
  s.recurringPayables.create({ description: "Aluguel do salão", category: "aluguel", amountCents: 450000, dayOfMonth: 10 });
  s.recurringPayables.create({ description: "Conta de energia", category: "energia", amountCents: 89000, dayOfMonth: 15 });
  s.recurringPayables.create({ description: "Internet", category: "outros", amountCents: 14990, dayOfMonth: 20 });
  s.recurringPayables.create({ description: "Folha de pagamento", category: "salario", amountCents: 1800000, dayOfMonth: 5 });
  s.recurringPayables.generate({ months: 2 }); // mês atual e o próximo
  // Vale-refeição com taxa, como exemplo de forma de pagamento personalizada
  s.paymentMethods.create({ code: "vale_refeicao", name: "Vale-refeição", feePercent: 6, settlementDays: 30, position: 7 });
  s.payables.create({
    description: "Compra de queijos",
    supplierId: laticinios.id,
    category: "fornecedor",
    amountCents: 62000,
    dueDate: addDays(t, -2), // já vencida, para ver o filtro "vencida"
  });

  // Pedido online pelo cardápio: taxa de entrega fixa, pedido mínimo e um cupom de boas-vindas
  s.online.updateSettings({ deliveryFeeCents: 800, minOrderCents: 3000 }, dono);
  s.online.saveCoupon(null, { code: "BEMVINDO", kind: "percent", value: 10 }, dono);

  // Fidelidade: a cada 10 compras de R$ 30,00 ou mais, um refrigerante grátis (vale 60 dias)
  s.loyalty.updateSettings({
    active: true,
    stampsRequired: 10,
    minPurchaseCents: 3000,
    rewardProductId: refri.id,
    rewardValidDays: 60,
  });

  // Um turno de exemplo já fechado, para os relatórios terem dados:
  // uma mesa do João e um delivery da Ana.
  s.cash.open({ openingCents: 20000 }, caixa.id);
  const mesa = s.orders.create(
    {
      type: "mesa",
      tableId: 1,
      send: true,
      items: [
        { productId: bolonhesa.id, quantity: 2 },
        { productId: refri.id, quantity: 2 },
      ],
    },
    joao.id,
  );
  for (let k = 0; k < 3; k++) s.orders.advance(mesa.id); // em preparo -> pronto -> entregue
  const conta = s.bills.get(mesa.billId!);
  s.bills.close(conta.id, {
    payments: [
      { method: "cartao_credito", amountCents: 6000 },
      { method: "dinheiro", amountCents: conta.totals.totalCents - 6000 },
    ],
  });
  const delivery = s.orders.create(
    { type: "delivery", customerId: ana.id, deliveryFeeCents: 800, items: [{ productId: frango.id }] },
    caixa.id,
  );
  s.orders.close(delivery.id, { payments: [{ method: "pix", amountCents: delivery.totals.totalCents }] });
  const turno = s.cash.current()!;
  s.cash.close({ countedCents: turno.totals.expectedCashCents }, caixa.id);
});

console.log(`Banco populado em ${DB_PATH}`);
console.log("Caixa fechado: abra com POST /cash/open antes de receber pagamentos.");
console.log(`Usuários: dono, gerente, caixa, joao (garçom), cozinha — senha "${SEED_PASSWORD}"`);
db.close();
