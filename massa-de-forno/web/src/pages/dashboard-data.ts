import { api } from "../api/client";
import type { Bill, Ingredient, Order, ProductRanking, RestaurantTable, Summary, User } from "../api/types";
import { ADMIN, FLOOR, can } from "../auth/AuthContext";
import { addDays, isoDate } from "../lib/format";
import { orderStatusLabel } from "../lib/orders";

/** Tudo o que o painel mostra. O que o perfil não pode ver vem como null. */
export interface DashboardData {
  orders: Order[];
  tables: RestaurantTable[];
  lowStock: Ingredient[];
  /** Contas de mesa abertas (só salão/caixa/gestão). */
  bills: Bill[] | null;
  /** Só dono e gerente. */
  today: Summary | null;
  yesterday: Summary | null;
  topProducts: ProductRanking[] | null;
}

export async function loadDashboard(user: User): Promise<DashboardData> {
  const now = new Date();
  const todayStr = isoDate(now);
  const admin = can(user, ADMIN);
  const [orders, tables, lowStock, bills, today, yesterday, products] = await Promise.all([
    api<Order[]>("/orders", { query: { status: "ativos" } }),
    api<RestaurantTable[]>("/tables"),
    api<Ingredient[]>("/ingredients", { query: { lowStock: true } }),
    can(user, FLOOR) ? api<Bill[]>("/bills", { query: { status: "aberta" } }) : null,
    admin ? api<Summary>("/reports/summary", { query: { from: todayStr, to: todayStr } }) : null,
    admin
      ? api<Summary>("/reports/summary", { query: { from: isoDate(addDays(now, -1)), to: isoDate(addDays(now, -1)) } })
      : null,
    admin
      ? api<{ products: ProductRanking[] }>("/reports/products", {
          query: { from: isoDate(addDays(now, -6)), to: todayStr },
        })
      : null,
  ]);
  return {
    orders,
    tables,
    lowStock,
    bills,
    today,
    yesterday,
    topProducts: products ? products.products.filter((p) => p.quantity > 0).slice(0, 5) : null,
  };
}

// ---------------------------------------------------------------------------
// Fila da direita: "Em andamento" e "Aguardando pagamento"
// ---------------------------------------------------------------------------
export interface QueueEntry {
  key: string;
  code: string;
  kind: "mesa" | "balcao" | "delivery";
  title: string;
  detail: string;
  since: string;
  /** Selo da direita: status do pedido ou valor a pagar. */
  badge: { label: string; tone: "info" | "warn" | "ok" | "neutral" | "money" };
}

const IN_PROGRESS = new Set(["aberto", "em_preparo", "pronto"]);

export const STATUS_TONE: Record<string, QueueEntry["badge"]["tone"]> = {
  aberto: "neutral",
  em_preparo: "warn",
  pronto: "ok",
  entregue: "info",
};

export function itemCount(o: Order) {
  return o.items.filter((i) => i.status !== "cancelado").reduce((s, i) => s + i.quantity, 0);
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function orderCode(o: Order, tableNumber: number | undefined) {
  if (o.type === "mesa") return `M${tableNumber ?? "?"}`;
  return `${o.type === "balcao" ? "B" : "D"}${o.id}`;
}

function orderTitle(o: Order, tableNumber: number | undefined) {
  if (o.customerName) return o.customerName;
  if (o.type === "mesa") return `Mesa ${tableNumber ?? "?"}`;
  return o.type === "balcao" ? "Balcão" : "Delivery";
}

/** Pedidos esperando confirmação, na cozinha ou esperando entrega. */
export function inProgress(d: DashboardData): Order[] {
  return d.orders.filter((o) => IN_PROGRESS.has(o.status));
}

export function inProgressEntries(d: DashboardData): QueueEntry[] {
  const numberOf = new Map(d.tables.map((t) => [t.id, t.number]));
  return inProgress(d)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((o) => {
      const n = o.tableId ? numberOf.get(o.tableId) : undefined;
      return {
        key: `o${o.id}`,
        code: orderCode(o, n),
        kind: o.type,
        title: orderTitle(o, n),
        detail: `Pedido #${o.id} · ${plural(itemCount(o), "item", "itens")}`,
        since: o.createdAt,
        badge: { label: orderStatusLabel(o), tone: STATUS_TONE[o.status] ?? "neutral" },
      };
    });
}

/**
 * Aguardando pagamento: contas de mesa com tudo entregue e saldo a pagar,
 * e pedidos de balcão/delivery já entregues e ainda não pagos.
 */
export function awaitingPayment(d: DashboardData) {
  const bills = (d.bills ?? []).filter(
    (b) => b.orders.length > 0 && b.pendingOrderIds.length === 0 && b.totals.remainingCents > 0,
  );
  const orders = d.orders.filter((o) => o.type !== "mesa" && o.status === "entregue");
  return { bills, orders };
}

export function awaitingEntries(d: DashboardData, money: (c: number) => string): QueueEntry[] {
  const { bills, orders } = awaitingPayment(d);
  const fromBills: QueueEntry[] = bills.map((b) => {
    const numbers = b.tables.map((t) => t.number).sort((x, y) => x - y);
    return {
      key: `b${b.id}`,
      code: `M${b.tableNumber}`,
      kind: "mesa",
      title: b.customerName ?? `Mesa ${numbers.join(" + ")}`,
      detail: `Conta #${b.id} · ${plural(b.orders.length, "pedido", "pedidos")}`,
      since: b.openedAt,
      badge: { label: money(b.totals.remainingCents), tone: "money" },
    };
  });
  const fromOrders: QueueEntry[] = orders.map((o) => ({
    key: `o${o.id}`,
    code: orderCode(o, undefined),
    kind: o.type,
    title: orderTitle(o, undefined),
    detail: `Pedido #${o.id} · ${plural(itemCount(o), "item", "itens")}`,
    since: o.createdAt,
    badge: { label: money(o.totals.totalCents), tone: "money" },
  }));
  return [...fromBills, ...fromOrders].sort((a, b) => a.since.localeCompare(b.since));
}
