import type { KitchenEntry, KitchenItemStatus, OrderType } from "../../api/types";

/** Uma comanda na tela: os itens de um envio de um pedido. */
export interface KitchenTicket {
  key: string;
  orderId: number;
  sendBatch: number | null;
  orderType: OrderType;
  tableNumber: number | null;
  customerName: string | null;
  orderNotes: string | null;
  sentAt: string;
  items: KitchenEntry[];
  /** Etapa da comanda: a do item mais atrasado (fila antes de preparo antes de pronto). */
  stage: KitchenItemStatus;
  /** Desde quando está na etapa (o item mais antigo nela). */
  stageSince: string;
  /** Só uma parte do envio (o resto ainda está sendo preparado ou já ficou pronto). */
  partial: boolean;
}

export const STAGES: { status: KitchenItemStatus; label: string; action: string }[] = [
  { status: "na_fila", label: "Na fila", action: "Começar" },
  { status: "em_preparo", label: "Em preparo", action: "Pronto" },
  { status: "pronto", label: "Prontos", action: "Entregue" },
];

const RANK: Record<KitchenItemStatus, number> = { na_fila: 0, em_preparo: 1, pronto: 2 };

export function actionFor(status: KitchenItemStatus) {
  return STAGES[RANK[status]]!.action;
}

/** Etapas por onde o item passa para ir de `from` até `to` (sem contar `to`). */
export function stagesBetween(from: KitchenItemStatus, to: KitchenItemStatus) {
  return STAGES.slice(RANK[from], RANK[to]).map((s) => s.status);
}

/**
 * Agrupa os itens em comandas (pedido + envio), da mais antiga para a mais nova. O que já está
 * pronto vai para uma comanda à parte em "Prontos", para o garçom levar (ex.: a bebida do bar
 * fica pronta antes da lasanha).
 */
export function groupTickets(entries: KitchenEntry[], all: KitchenEntry[] = entries): KitchenTicket[] {
  const map = new Map<string, KitchenEntry[]>();
  for (const e of entries) {
    const key = `${e.orderId}-${e.sendBatch ?? 0}-${e.status === "pronto" ? "pronto" : "preparo"}`;
    map.set(key, [...(map.get(key) ?? []), e]);
  }
  // Total do envio em todos os setores (`all`): o filtro de setor não esconde que falta algo.
  const sends = new Map<string, number>();
  for (const e of all) {
    const send = `${e.orderId}-${e.sendBatch ?? 0}`;
    sends.set(send, (sends.get(send) ?? 0) + 1);
  }
  const tickets = [...map.entries()].map(([key, items]): KitchenTicket => {
    const first = items[0]!;
    const stage = items.reduce<KitchenItemStatus>((s, i) => (RANK[i.status] < RANK[s] ? i.status : s), "pronto");
    const stageSince = items
      .filter((i) => i.status === stage)
      .map((i) => i.statusSince)
      .sort()[0]!;
    return {
      key,
      orderId: first.orderId,
      sendBatch: first.sendBatch,
      orderType: first.orderType,
      tableNumber: first.tableNumber,
      customerName: first.customerName,
      orderNotes: first.orderNotes,
      sentAt: items.map((i) => i.sentAt).sort()[0]!,
      items,
      stage,
      stageSince,
      partial: items.length < sends.get(`${first.orderId}-${first.sendBatch ?? 0}`)!,
    };
  });
  return tickets.sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.orderId - b.orderId);
}

export function ticketTitle(t: Pick<KitchenTicket, "orderType" | "tableNumber" | "customerName">) {
  if (t.orderType === "mesa") return `Mesa ${t.tableNumber ?? "?"}`;
  const kind = t.orderType === "balcao" ? "Balcão" : "Delivery";
  return t.customerName ? `${kind} · ${t.customerName}` : kind;
}

/**
 * Minutos que acendem o alerta: no preparo (fila + preparo) conta desde o envio; nos prontos,
 * o tempo esperando o garçom levar.
 */
export const LATE_MINUTES = {
  cooking: { warn: 10, late: 20 },
  ready: { warn: 5, late: 10 },
};

export function minutesSince(iso: string, now: Date) {
  return Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60000));
}

export function lateness(t: KitchenTicket, now: Date): "ok" | "warn" | "late" {
  const limits = t.stage === "pronto" ? LATE_MINUTES.ready : LATE_MINUTES.cooking;
  const min = minutesSince(t.stage === "pronto" ? t.stageSince : t.sentAt, now);
  return min >= limits.late ? "late" : min >= limits.warn ? "warn" : "ok";
}

export function sectorLabel(sector: string) {
  return sector.charAt(0).toUpperCase() + sector.slice(1);
}
