import type { Order, OrderItem } from "../../api/types";

export const ITEM_STATUS_LABEL: Record<string, string> = {
  pendente: "Não enviado",
  na_fila: "Na fila",
  em_preparo: "Em preparo",
  pronto: "Pronto",
  entregue: "Entregue",
  cancelado: "Cancelado",
};

export const ITEM_STATUS_TONE: Record<string, string> = {
  pendente: "neutral",
  na_fila: "neutral",
  em_preparo: "warn",
  pronto: "ok",
  entregue: "info",
  cancelado: "danger",
};

/** Título da linha: o nome do cliente ou a mesa / o canal. */
export function orderTitle(o: Order, tableNumber: number | undefined) {
  if (o.customerName) return o.type === "mesa" ? `${o.customerName} · Mesa ${tableNumber ?? "?"}` : o.customerName;
  if (o.type === "mesa") return `Mesa ${tableNumber ?? "?"}`;
  return o.type === "balcao" ? "Balcão" : "Delivery";
}

/** O que a cozinha prepara: as escolhas de um combo, ou o próprio item. Sem cancelados. */
export function kitchenItems(o: Order): OrderItem[] {
  return o.items.flatMap((i) => (i.children.length ? i.children : [i])).filter((i) => i.status !== "cancelado");
}

/** Resumo da cozinha para a lista: "2 de 3 prontos", "1 não enviado". Nada se já acabou. */
export function itemProgress(o: Order): string | null {
  if (o.status === "fechado" || o.status === "cancelado" || o.status === "entregue") return null;
  const items = kitchenItems(o);
  if (!items.length) return null;
  const pending = items.filter((i) => i.status === "pendente").length;
  const ready = items.filter((i) => i.status === "pronto" || i.status === "entregue").length;
  const parts = [`${ready} de ${items.length} ${items.length === 1 ? "pronto" : "prontos"}`];
  if (pending) parts.push(`${pending} não ${pending === 1 ? "enviado" : "enviados"} à cozinha`);
  return parts.join(" · ");
}
