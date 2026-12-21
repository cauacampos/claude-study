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
    /** Vendas pagas: contas de mesa + pedidos de balcão/delivery. */
    closedSales: number;
    canceledOrders: number;
    revenueCents: number;
    /** Faturamento / vendas (na mesa, é o valor médio por conta). */
    averageTicketCents: number;
    byPaymentMethod: Record<string, number>;
    byChannel: Record<string, { sales: number; revenueCents: number }>;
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

    // Uma "venda" é uma conta de mesa paga ou um pedido de balcão/delivery pago.
    const paidBills = this.db
      .prepare(`SELECT COUNT(*) AS n FROM table_bills WHERE status = 'paga' AND substr(closed_at, 1, 10) BETWEEN ? AND ?`)
      .get(from, to) as Row;
    const paidOrders = this.db
      .prepare(
        `SELECT type, COUNT(*) AS n FROM orders
         WHERE status = 'fechado' AND type != 'mesa' AND substr(closed_at, 1, 10) BETWEEN ? AND ?
         GROUP BY type`,
      )
      .all(from, to) as Row[];
    const canceled = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelado' AND substr(closed_at, 1, 10) BETWEEN ? AND ?`,
      )
      .get(from, to) as Row;

    // Faturamento = pagamentos (contas a receber) das vendas fechadas no período.
    const payments = this.db
      .prepare(
        `SELECT r.payment_method, r.amount_cents, CASE WHEN r.bill_id IS NOT NULL THEN 'mesa' ELSE o.type END AS channel
         FROM receivables r
         LEFT JOIN orders o ON o.id = r.order_id
         LEFT JOIN table_bills b ON b.id = r.bill_id
         WHERE r.status != 'cancelada' AND (
           (o.status = 'fechado' AND substr(o.closed_at, 1, 10) BETWEEN ? AND ?) OR
           (b.status = 'paga'    AND substr(b.closed_at, 1, 10) BETWEEN ? AND ?)
         )`,
      )
      .all(from, to, from, to) as Row[];

    const byPaymentMethod: Record<string, number> = {};
    const byChannel: Record<string, { sales: number; revenueCents: number }> = {};
    const channel = (name: string) => (byChannel[name] ??= { sales: 0, revenueCents: 0 });
    let revenueCents = 0;
    for (const p of payments) {
      revenueCents += p.amount_cents;
      byPaymentMethod[p.payment_method] = (byPaymentMethod[p.payment_method] ?? 0) + p.amount_cents;
      channel(p.channel).revenueCents += p.amount_cents;
    }
    if (paidBills.n) channel("mesa").sales = paidBills.n;
    for (const o of paidOrders) channel(o.type).sales = o.n;
    const closedSales = paidBills.n + paidOrders.reduce((sum, o) => sum + o.n, 0);

    const sum = (sql: string, ...params: string[]): number =>
      ((this.db.prepare(sql).get(...params) as Row).total as number | null) ?? 0;

    return {
      period: { from, to },
      sales: {
        closedSales,
        canceledOrders: canceled.n,
        revenueCents,
        averageTicketCents: closedSales ? Math.round(revenueCents / closedSales) : 0,
        byPaymentMethod,
        byChannel,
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
