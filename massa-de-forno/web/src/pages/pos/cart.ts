import type { Product } from "../../api/types";

/** Uma escolha de combo: qual produto em qual grupo. */
export interface Choice {
  groupId: number;
  productId: number;
}

/** Linha do pedido que está sendo montado (ainda não enviado à API). */
export interface CartLine {
  key: string;
  product: Product;
  quantity: number;
  notes: string;
  /** Só combos. */
  choices: Choice[];
}

/** Máximo de unidades por linha nos pedidos da equipe (a API recusa acima disto). */
export const MAX_LINE_QUANTITY = 99;
const cap = (n: number) => Math.min(n, MAX_LINE_QUANTITY);

/** Mesmo produto com as mesmas escolhas e observação = mesma linha (soma a quantidade). */
export function lineKey(productId: number, choices: Choice[], notes = "") {
  const c = [...choices]
    .sort((a, b) => a.groupId - b.groupId || a.productId - b.productId)
    .map((x) => `${x.groupId}:${x.productId}`)
    .join(",");
  return `${productId}|${c}|${notes.trim()}`;
}

/** Preço de uma unidade: preço do produto + acréscimos das escolhas do combo. */
export function unitPrice(line: Pick<CartLine, "product" | "choices">) {
  let cents = line.product.priceCents;
  for (const c of line.choices) {
    const group = line.product.comboGroups.find((g) => g.id === c.groupId);
    cents += group?.options.find((o) => o.productId === c.productId)?.extraPriceCents ?? 0;
  }
  return cents;
}

export function lineTotal(line: CartLine) {
  return unitPrice(line) * line.quantity;
}

/** Texto curto das escolhas ("Lasanha de Frango + Suco"). */
export function choicesLabel(line: Pick<CartLine, "product" | "choices">) {
  return line.choices
    .map((c) => {
      const g = line.product.comboGroups.find((x) => x.id === c.groupId);
      return g?.options.find((o) => o.productId === c.productId)?.productName ?? "?";
    })
    .join(" + ");
}

export function addLine(cart: CartLine[], product: Product, quantity: number, choices: Choice[] = [], notes = "") {
  const key = lineKey(product.id, choices, notes);
  const existing = cart.find((l) => l.key === key);
  if (existing) return cart.map((l) => (l.key === key ? { ...l, quantity: cap(l.quantity + quantity) } : l));
  return [...cart, { key, product, quantity: cap(quantity), notes: notes.trim(), choices }];
}

/** Muda a quantidade; 0 remove a linha. */
export function setQuantity(cart: CartLine[], key: string, quantity: number) {
  return quantity <= 0 ? cart.filter((l) => l.key !== key) : cart.map((l) => (l.key === key ? { ...l, quantity: cap(quantity) } : l));
}

/** Muda a observação: a linha ganha outra chave e pode se juntar a uma igual. */
export function setNotes(cart: CartLine[], key: string, notes: string) {
  const idx = cart.findIndex((l) => l.key === key);
  if (idx < 0) return cart;
  const line = cart[idx];
  const newKey = lineKey(line.product.id, line.choices, notes);
  if (newKey === key) return cart;
  const rest = cart.filter((l) => l.key !== key);
  if (rest.some((l) => l.key === newKey)) {
    return rest.map((l) => (l.key === newKey ? { ...l, quantity: cap(l.quantity + line.quantity) } : l));
  }
  rest.splice(idx, 0, { ...line, key: newKey, notes: notes.trim() });
  return rest;
}

/** Quantidade de um produto somando todas as linhas (para o contador do card). */
export function quantityOf(cart: CartLine[], productId: number) {
  return cart.filter((l) => l.product.id === productId).reduce((s, l) => s + l.quantity, 0);
}

/** "8,00" / "8" / "R$ 1.234,50" → centavos (null se inválido). */
export function parseMoney(text: string): number | null {
  const t = text.replace(/[^\d,.]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (!t) return 0;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}
