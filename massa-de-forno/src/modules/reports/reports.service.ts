import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError } from "../../shared/errors.js";
import { today } from "../../shared/dates.js";
import { dateOnly } from "../../shared/validation.js";

export const summaryFiltersSchema = z.object({
  from: dateOnly.optional(), // padrão: hoje
  to: dateOnly.optional(), // padrão: igual a "from"
});

export interface Summary {
  period: { from: string; to: string };
  sales: {
    closedOrders: number;
    canceledOrders: number;
    revenueCents: number;
    averageTicketCents: number;
    byPaymentMethod: Record<string, number>;
    byOrderType: Record<string, { orders: number; revenueCents: number }>;
  };
  finance: {
    receivablesPendingCents: number;
    receivablesOverdueCents: number;
    payablesPendingCents: number;
    payablesOverdueCents: number;
    payablesDueInPeriodCents: number;
  };
  lowStock: { id: number; name: string; unit: string; stockQuantity: number; minStock: number }[];
}

type Row = Record<string, any>;

/**
 * Relatórios somente-leitura. As datas de pedidos são comparadas pela parte
 * YYYY-MM-DD do campo closed_at (UTC) — suficiente para começar; ver
 * docs/features-sugeridas.md sobre fuso horário.
 */
export class ReportsService {
  constructor(private readonly db: Database) {}

  summary(input: z.input<typeof summaryFiltersSchema> = {}): Summary {
    const f = summaryFiltersSchema.parse(input);
    const from = f.from ?? today();
    const to = f.to ?? from;
    if (to < from) throw new AppError('"to" não pode ser anterior a "from"');
    const now = today();

    const closedIds = (
      this.db
        .prepare(
          `SELECT id, type FROM orders WHERE status = 'fechado' AND substr(closed_at, 1, 10) BETWEEN ? AND ?`,
        )
        .all(from, to) as Row[]
    );
    const canceled = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelado' AND substr(closed_at, 1, 10) BETWEEN ? AND ?`,
      )
      .get(from, to) as Row;

    // Faturamento = soma dos pagamentos (contas a receber) gerados pelos pedidos fechados no período.
    const payments = this.db
      .prepare(
        `SELECT r.payment_method, r.amount_cents, o.type
         FROM receivables r JOIN orders o ON o.id = r.order_id
         WHERE o.status = 'fechado' AND substr(o.closed_at, 1, 10) BETWEEN ? AND ? AND r.status != 'cancelada'`,
      )
      .all(from, to) as Row[];

    const byPaymentMethod: Record<string, number> = {};
    const byOrderType: Record<string, { orders: number; revenueCents: number }> = {};
    let revenueCents = 0;
    for (const p of payments) {
      revenueCents += p.amount_cents;
      byPaymentMethod[p.payment_method] = (byPaymentMethod[p.payment_method] ?? 0) + p.amount_cents;
      byOrderType[p.type] ??= { orders: 0, revenueCents: 0 };
      byOrderType[p.type]!.revenueCents += p.amount_cents;
    }
    for (const o of closedIds) {
      byOrderType[o.type] ??= { orders: 0, revenueCents: 0 };
      byOrderType[o.type]!.orders += 1;
    }

    const sum = (sql: string, ...params: string[]): number =>
      ((this.db.prepare(sql).get(...params) as Row).total as number | null) ?? 0;

    return {
      period: { from, to },
      sales: {
        closedOrders: closedIds.length,
        canceledOrders: canceled.n,
        revenueCents,
        averageTicketCents: closedIds.length ? Math.round(revenueCents / closedIds.length) : 0,
        byPaymentMethod,
        byOrderType,
      },
      finance: {
        receivablesPendingCents: sum("SELECT SUM(amount_cents) AS total FROM receivables WHERE status = 'pendente'"),
        receivablesOverdueCents: sum(
          "SELECT SUM(amount_cents) AS total FROM receivables WHERE status = 'pendente' AND due_date < ?",
          now,
        ),
        payablesPendingCents: sum("SELECT SUM(amount_cents) AS total FROM payables WHERE status = 'pendente'"),
        payablesOverdueCents: sum(
          "SELECT SUM(amount_cents) AS total FROM payables WHERE status = 'pendente' AND due_date < ?",
          now,
        ),
        payablesDueInPeriodCents: sum(
          "SELECT SUM(amount_cents) AS total FROM payables WHERE status = 'pendente' AND due_date BETWEEN ? AND ?",
          from,
          to,
        ),
      },
      lowStock: (
        this.db
          .prepare(
            `SELECT id, name, unit, stock_quantity, min_stock FROM ingredients
             WHERE active = 1 AND stock_quantity <= min_stock ORDER BY name`,
          )
          .all() as Row[]
      ).map((r) => ({
        id: r.id,
        name: r.name,
        unit: r.unit,
        stockQuantity: r.stock_quantity,
        minStock: r.min_stock,
      })),
    };
  }
}
