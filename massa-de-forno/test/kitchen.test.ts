import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.js";
import { deriveOrderStatus, wrap } from "../src/modules/orders/orders.service.js";

/** Cardápio com bar e um combo: "Combo Executivo" = 1 prato + 1 bebida (suco +R$ 3). */
function setupWithCombo() {
  const ctx = setup();
  const { s, lasanha, refri } = ctx;
  const cerveja = s.products.create({
    name: "Cerveja",
    category: "bebidas",
    sector: "bar",
    priceCents: 1200,
    recipe: [{ ingredientId: refri.id, quantity: 1 }],
  });
  const suco = s.products.create({ name: "Suco", category: "bebidas", sector: "bar", priceCents: 1000 });
  const combo = s.products.create({
    name: "Combo Executivo",
    category: "combos",
    kind: "combo",
    priceCents: 5500,
    comboGroups: [
      { name: "Prato", options: [{ productId: lasanha.id }] },
      {
        name: "Bebida",
        options: [
          { productId: cerveja.id },
          { productId: suco.id, extraPriceCents: 300 },
        ],
      },
    ],
  });
  const [prato, bebida] = combo.comboGroups as [(typeof combo.comboGroups)[0], (typeof combo.comboGroups)[0]];
  return { ...ctx, cerveja, suco, combo, prato, bebida };
}

test("status do pedido é calculado a partir dos itens", () => {
  assert.equal(deriveOrderStatus([]), "aberto");
  assert.equal(deriveOrderStatus(["pendente", "entregue"]), "aberto");
  assert.equal(deriveOrderStatus(["na_fila", "pronto"]), "em_preparo");
  assert.equal(deriveOrderStatus(["pronto", "entregue"]), "pronto");
  assert.equal(deriveOrderStatus(["entregue", "entregue"]), "entregue");
});

test("quebra de linha da comanda mantém o recuo", () => {
  assert.deepEqual(wrap("   >> sem cebola", 42), ["   >> sem cebola"]);
  assert.deepEqual(wrap("   >> bem passada e sem sal", 16), ["   >> bem", "     passada e", "     sem sal"]);
});

test("cada item tem seu status e a hora de cada etapa", () => {
  const { s, db, mesa1, lasanha, refrigerante } = setup();
  const o = s.orders.create({
    type: "mesa",
    tableId: mesa1.id,
    items: [{ productId: lasanha.id }, { productId: refrigerante.id }],
    send: true, // já envia à cozinha
  });
  const [prato, bebida] = o.items as [(typeof o.items)[0], (typeof o.items)[0]];
  assert.equal(prato.status, "na_fila");
  assert.equal(prato.sendBatch, 1);

  // Item que não foi enviado não pode avançar
  const extra = s.orders.addItem(o.id, { productId: lasanha.id }).items[2]!;
  assert.throws(() => s.orders.advanceItem(o.id, extra.id), /não foi enviado/);
  s.orders.removeItem(o.id, extra.id);

  // Simula a passagem do tempo: enviado há 20 minutos
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  db.prepare("UPDATE order_items SET sent_at = ? WHERE order_id = ?").run(ago(20), o.id);

  s.orders.advanceItem(o.id, prato.id); // começou a preparar agora (20 min na fila)
  db.prepare("UPDATE order_items SET started_at = ? WHERE id = ?").run(ago(15), prato.id);
  let current = s.orders.advanceItem(o.id, prato.id); // pronto (15 min de preparo)
  assert.equal(current.status, "em_preparo"); // a bebida ainda está na fila

  s.orders.advanceItem(o.id, bebida.id);
  s.orders.advanceItem(o.id, bebida.id);
  current = s.orders.get(o.id);
  assert.equal(current.status, "pronto");

  current = s.orders.deliver(o.id); // garçom serve tudo o que está pronto
  assert.equal(current.status, "entregue");
  const times = current.items[0]!.times;
  assert.equal(times.queueMinutes, 5);
  assert.equal(times.prepMinutes, 15);
  assert.equal(times.totalMinutes, 20);
  assert.throws(() => s.orders.deliver(o.id), /Nenhum item pronto/);
});

test("combo com escolhas: preço com acréscimo, itens separados na cozinha e baixa de estoque", () => {
  const { s, combo, prato, bebida, lasanha, suco, cerveja, massa } = setupWithCombo();
  // Custo do combo considera a opção mais cara de cada grupo
  assert.equal(combo.costCents, 600 + 300);

  const o = s.orders.create({
    type: "balcao",
    items: [
      {
        productId: combo.id,
        quantity: 2,
        notes: "sem queijo",
        choices: [
          { groupId: prato.id, productId: lasanha.id },
          { groupId: bebida.id, productId: suco.id, notes: "sem gelo" },
        ],
      },
    ],
  });
  const item = o.items[0]!;
  // Observação do combo vai para a escolha sem observação própria
  assert.deepEqual(item.children.map((c) => c.notes), ["sem queijo", "sem gelo"]);
  assert.equal(item.unitPriceCents, 5800); // 5500 + 300 do suco
  assert.equal(o.totals.subtotalCents, 11600);
  assert.equal(item.children.length, 2);
  assert.deepEqual(
    item.children.map((c) => [c.productName, c.quantity, c.comboGroupName, c.totalCents]),
    [
      ["Lasanha", 2, "Prato", 0],
      ["Suco", 2, "Bebida", 0],
    ],
  );

  s.orders.send(o.id);
  assert.equal(s.ingredients.get(massa.id).stockQuantity, 9.6); // 2 lasanhas

  // Combo não avança sozinho: cada escolha é preparada separadamente
  assert.throws(() => s.orders.advanceItem(o.id, item.id), /avance cada item/);
  const lasanhaItem = item.children[0]!;
  s.orders.advanceItem(o.id, lasanhaItem.id);
  assert.equal(s.orders.get(o.id).items[0]!.status, "na_fila"); // o suco ainda está na fila

  // Escolhas inválidas
  const base = { productId: combo.id };
  assert.throws(() => s.orders.addItem(o.id, { ...base, choices: [{ groupId: prato.id, productId: lasanha.id }] }), /escolha 1/);
  assert.throws(
    () =>
      s.orders.addItem(o.id, {
        ...base,
        choices: [
          { groupId: prato.id, productId: cerveja.id },
          { groupId: bebida.id, productId: suco.id },
        ],
      }),
    /não é opção/,
  );
  assert.throws(
    () => s.orders.addItem(o.id, { productId: lasanha.id, choices: [{ groupId: prato.id, productId: lasanha.id }] }),
    /não é combo/,
  );
});

test("cancelar item: não é cobrado; combo cancela inteiro; tudo cancelado cancela o pedido", () => {
  const { s, combo, prato, bebida, lasanha, cerveja, refrigerante } = setupWithCombo();
  const o = s.orders.create({
    type: "balcao",
    items: [
      { productId: refrigerante.id },
      {
        productId: combo.id,
        choices: [
          { groupId: prato.id, productId: lasanha.id },
          { groupId: bebida.id, productId: cerveja.id },
        ],
      },
    ],
    send: true,
  });
  const [refriItem, comboItem] = o.items as [(typeof o.items)[0], (typeof o.items)[0]];
  assert.equal(o.totals.subtotalCents, 700 + 5500);

  assert.throws(() => s.orders.cancelItem(o.id, comboItem.children[0]!.id, { reason: "x" }), /cancele o combo inteiro/);
  let current = s.orders.cancelItem(o.id, comboItem.id, { reason: "Cliente desistiu" });
  assert.equal(current.items[1]!.status, "cancelado");
  assert.ok(current.items[1]!.children.every((c) => c.status === "cancelado"));
  assert.equal(current.totals.subtotalCents, 700);
  assert.throws(() => s.orders.cancelItem(o.id, comboItem.id, { reason: "x" }), /já está cancelado/);

  current = s.orders.cancelItem(o.id, refriItem.id, { reason: "Derrubou" });
  assert.equal(current.status, "cancelado");
});

test("comandas: uma por setor, com mesa, número do envio e observações", () => {
  const { s, mesa1, lasanha, cerveja } = setupWithCombo();
  const garcom = s.users.setup({ name: "João", username: "joao", password: "senha123" });
  const o = s.orders.create(
    {
      type: "mesa",
      tableId: mesa1.id,
      items: [
        { productId: lasanha.id, quantity: 2, notes: "bem passada" },
        { productId: cerveja.id },
      ],
    },
    garcom.id,
  );
  const { tickets } = s.orders.send(o.id);
  assert.deepEqual(tickets.map((t) => t.sector).sort(), ["bar", "cozinha"]);
  const cozinha = tickets.find((t) => t.sector === "cozinha")!.text;
  assert.match(cozinha, /MASSA DE FORNO - COZINHA/);
  assert.match(cozinha, /Pedido #\d+  MESA 1 +Envio 1/);
  assert.match(cozinha, /Atend\.: João/);
  assert.match(cozinha, /2x Lasanha/);
  assert.match(cozinha, />> bem passada/);
  assert.doesNotMatch(cozinha, /Cerveja/);
  assert.ok(cozinha.split("\n").every((line) => line.length <= 42));

  // Segundo envio gera só os itens novos; reimpressão do primeiro continua possível
  s.orders.addItem(o.id, { productId: cerveja.id });
  const second = s.orders.send(o.id).tickets;
  assert.deepEqual(second.map((t) => t.sector), ["bar"]);
  assert.match(second[0]!.text, /Envio 2/);
  assert.equal(s.orders.tickets(o.id, 1).length, 2);
});

test("fila da cozinha: por setor, do mais antigo ao mais novo", () => {
  const { s, mesa1, lasanha, cerveja } = setupWithCombo();
  const a = s.orders.create({ type: "mesa", tableId: mesa1.id, notes: "aniversário", items: [{ productId: lasanha.id }], send: true });
  s.orders.create({ type: "balcao", customerName: "Ana", items: [{ productId: lasanha.id }, { productId: cerveja.id }], send: true });
  s.orders.create({ type: "balcao", items: [{ productId: lasanha.id }] }); // não enviado: fora da fila

  const cozinha = s.orders.kitchenQueue({ sector: "cozinha" });
  assert.equal(cozinha.length, 2);
  assert.equal(cozinha[0]!.tableNumber, 1);
  assert.equal(cozinha[0]!.orderNotes, "aniversário");
  assert.equal(cozinha[0]!.statusSince, cozinha[0]!.sentAt);
  assert.equal(cozinha[1]!.customerName, "Ana");
  assert.equal(s.orders.kitchenQueue({ sector: "bar" }).length, 1);

  // Pronto sai da fila de preparo, mas aparece na visão "prontos aguardando"
  s.orders.advanceItem(a.id, a.items[0]!.id);
  s.orders.advanceItem(a.id, a.items[0]!.id);
  assert.equal(s.orders.kitchenQueue({ sector: "cozinha", includeReady: "false" }).length, 1);
  assert.equal(s.orders.kitchenQueue({ sector: "cozinha" }).length, 2);
  const ready = s.orders.kitchenQueue({ sector: "cozinha" })[0]!;
  assert.equal(ready.status, "pronto");
  assert.ok(ready.statusSince >= ready.sentAt);

  // tela desatualizada: diz de onde espera avançar; se o item já mudou, 409 e nada muda
  assert.throws(() => s.orders.advanceItem(a.id, a.items[0]!.id, "na_fila"), /já está "pronto"/);
  assert.equal(s.orders.kitchenQueue({ sector: "cozinha" })[0]!.status, "pronto");
  s.orders.advanceItem(a.id, a.items[0]!.id, "pronto");
  assert.equal(s.orders.kitchenQueue({ sector: "cozinha" }).length, 1);
});
