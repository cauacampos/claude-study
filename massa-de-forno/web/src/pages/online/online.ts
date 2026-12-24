import { useCallback, useEffect, useMemo, useState } from "react";
import type { PaymentPreference, Product, PublicMenuItem } from "../../api/types";
import { addLine, type CartLine, type Choice } from "../pos/cart";

/** Limites do pedido do cliente (os mesmos da API). */
export const MAX_PER_LINE = 20;
export const MAX_UNITS = 30;
/** Observação por item (a mesma da API e da janela do combo). */
export const MAX_NOTES = 140;
/** Pedido do site que ninguém aceita nesse tempo é recusado sozinho (igual a ONLINE_AUTO_REJECT_MS na API). */
export const AUTO_REJECT_MINUTES = 120;

export const PAYMENT_LABEL: Record<PaymentPreference, string> = {
  pix: "Pix",
  dinheiro: "Dinheiro",
  cartao: "Cartão (débito ou crédito)",
};

/** O cardápio público no formato que o carrinho e a janela de combo do PDV usam. */
export function asProduct(p: PublicMenuItem): Product {
  return {
    ...p,
    active: true,
    comboGroups: p.comboGroups.map((g) => ({
      id: g.id,
      name: g.name,
      chooseQuantity: g.chooseQuantity,
      options: g.options.map((o) => ({ productId: o.productId, productName: o.name, extraPriceCents: o.extraPriceCents })),
    })),
  };
}

/** Gravar no aparelho sem quebrar a página (armazenamento bloqueado ou cheio). */
function safeSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sem armazenamento: o carrinho vale só nesta aba */
  }
}

/** Escolhas salvas que ainda existem no combo e enchem cada grupo. */
function validChoices(p: Product, choices: Choice[]): boolean {
  return p.comboGroups.every((g) => {
    const mine = choices.filter((c) => c && c.groupId === g.id);
    return mine.length === g.chooseQuantity && mine.every((c) => g.options.some((o) => o.productId === c.productId));
  }) && choices.every((c) => c && p.comboGroups.some((g) => g.id === c.groupId));
}

const CART_KEY = "mdf.carrinho";
interface StoredLine {
  productId: number;
  quantity: number;
  notes: string;
  choices: Choice[];
}

/**
 * Carrinho do cardápio online, guardado neste aparelho (sobrevive a recarregar e a ir para a
 * finalização). Os produtos vêm do cardápio carregado; o que saiu do cardápio some do carrinho.
 */
export function useOnlineCart(items: PublicMenuItem[] | null) {
  const byId = useMemo(() => new Map((items ?? []).map((p) => [p.id, asProduct(p)])), [items]);
  const [cart, setCartState] = useState<CartLine[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!items || loaded) return;
    let stored: StoredLine[] = [];
    try {
      const v = JSON.parse(localStorage.getItem(CART_KEY) ?? "[]");
      if (Array.isArray(v)) stored = v.slice(0, 40);
    } catch {
      /* carrinho estragado: começa vazio */
    }
    let next: CartLine[] = [];
    let units = 0;
    for (const l of stored) {
      const p = byId.get(Number(l.productId));
      if (!p || !Number.isInteger(l.quantity) || l.quantity < 1) continue;
      const choices = Array.isArray(l.choices) ? l.choices : [];
      // Combo cujas escolhas saíram do cardápio (ou incompletas): a linha não volta.
      if (p.kind === "combo" && !validChoices(p, choices)) continue;
      const quantity = Math.min(l.quantity, MAX_PER_LINE, MAX_UNITS - units);
      if (quantity < 1) break;
      units += quantity;
      next = addLine(next, p, quantity, p.kind === "combo" ? choices : [], String(l.notes ?? "").slice(0, MAX_NOTES));
    }
    setCartState(next);
    setLoaded(true);
  }, [items, byId, loaded]);
  const setCart = useCallback((fn: (c: CartLine[]) => CartLine[]) => {
    setCartState((c) => {
      const next = fn(c);
      const stored: StoredLine[] = next.map((l) => ({ productId: l.product.id, quantity: l.quantity, notes: l.notes, choices: l.choices }));
      safeSet(CART_KEY, JSON.stringify(stored));
      return next;
    });
  }, []);
  /** Esvazia só na tela, sem gravar nada (usado depois de "esquecer neste aparelho"). */
  const clearCart = useCallback(() => setCartState([]), []);
  return { cart, setCart, clearCart, byId, loaded };
}

const ORDERS_KEY = "mdf.pedidos";
/** Pedidos de mais de 2 dias não aparecem mais em "Seus pedidos". */
const KEEP_MS = 2 * 24 * 60 * 60 * 1000;
export interface MyOrder {
  code: string;
  id: number;
  at: number;
}

/** Pedidos que este aparelho fez pelo site (só o código para acompanhar). */
export function myOrders(): MyOrder[] {
  try {
    const v = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? "[]");
    return Array.isArray(v)
      ? v.filter((o) => typeof o?.code === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(o.code) && Date.now() - o.at < KEEP_MS).slice(-10)
      : [];
  } catch {
    return [];
  }
}

export function rememberOrder(o: MyOrder) {
  safeSet(ORDERS_KEY, JSON.stringify([...myOrders(), o].slice(-10)));
}

/** Tira do aparelho os pedidos com mais de 2 dias (chamado ao abrir o cardápio). */
export function pruneMyOrders() {
  const keep = myOrders();
  try {
    if (keep.length) localStorage.setItem(ORDERS_KEY, JSON.stringify(keep));
    else localStorage.removeItem(ORDERS_KEY);
  } catch {
    /* sem armazenamento */
  }
}

const CONTACT_KEY = "mdf.contato";
export interface Contact {
  name: string;
  phone: string;
  address: string;
  addressNotes: string;
}

/** Dados do cliente guardados neste aparelho só se ele marcar "lembrar". */
export function savedContact(): Contact | null {
  try {
    const v = JSON.parse(localStorage.getItem(CONTACT_KEY) ?? "null");
    return v && typeof v.name === "string" ? v : null;
  } catch {
    return null;
  }
}

export function saveContact(c: Contact | null) {
  try {
    if (c) localStorage.setItem(CONTACT_KEY, JSON.stringify(c));
    else localStorage.removeItem(CONTACT_KEY);
  } catch {
    /* sem armazenamento */
  }
}

/** Há algo deste cliente guardado no aparelho (pedido pelo site ou pela mesa)? */
export function hasDeviceData(): boolean {
  try {
    return [ORDERS_KEY, CONTACT_KEY, CART_KEY].some((k) => localStorage.getItem(k) !== null && localStorage.getItem(k) !== "[]") ||
      Object.keys(localStorage).some((k) => k.startsWith("mdf.mesa."));
  } catch {
    return false;
  }
}

/**
 * "Esquecer neste aparelho": tira os links dos pedidos, os dados lembrados, o carrinho e o
 * que o pedido pela mesa (QR) guardou (nome e pedidos da mesa).
 */
export function forgetDevice() {
  try {
    localStorage.removeItem(ORDERS_KEY);
    localStorage.removeItem(CONTACT_KEY);
    localStorage.removeItem(CART_KEY);
    for (const k of Object.keys(localStorage)) if (k.startsWith("mdf.mesa.")) localStorage.removeItem(k);
  } catch {
    /* sem armazenamento */
  }
}
