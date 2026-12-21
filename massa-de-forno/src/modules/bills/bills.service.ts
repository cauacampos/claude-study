import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { cents, dateOnly } from "../../shared/validation.js";
import type { TablesService } from "../tables/tables.service.js";
import type { Order, OrdersService } from "../orders/orders.service.js";
import {
  assertPaymentsMatch,
  paymentsSchema,
  type Receivable,
  type ReceivablesService,
} from "../receivables/receivables.service.js";

/**
 * CONTA DA MESA
 *
 * Quando os clientes sentam, a mesa ganha uma conta (aberta pelo primeiro
 * pedido ou manualmente em POST /tables/:id/open). Todos os pedidos feitos
 * na mesa entram nessa conta. Um pedido "entregue" está concluído, mas a mesa
 * continua ocupada: os clientes podem pedir mais (sobremesa, bebida...).
 *
 * A mesa só é liberada quando a conta é PAGA (POST /bills/:id/close), com o
 * total de todos os pedidos + taxa de serviço - desconto.
 */

export const BILL_STATUSES = ["aberta", "paga", "cancelada"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

export const openBillSchema = z.object({
  customerName: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export const updateBillSchema = z.object({
  customerName: z.string().trim().nullable().optional(),
  serviceFeePercent: z.number().min(0).max(100).optional(), // cliente pode recusar os 10%
  discountCents: cents.optional(),
  notes: z.string().trim().nullable().optional(),
});

export const closeBillSchema = z.object({
  discountCents: cents.optional(),
  // Pode ficar vazio só quando a conta não tem nada a pagar (ex.: todos os pedidos cancelados).
  payments: paymentsSchema.default([]),
});

export const billFiltersSchema = z.object({
  status: z.enum(BILL_STATUSES).optional(),
  tableId: z.coerce.number().int().positive().optional(),
  date: dateOnly.optional(), // dia de abertura (YYYY-MM-DD, UTC)
});

export interface BillTotals {
  /** Soma dos itens dos pedidos válidos (cancelados não entram). */
  subtotalCents: number;
  serviceFeeCents: number;
  discountCents: number;
  totalCents: number;
}

export interface Bill {
  id: number;
  tableId: number;
  tableNumber: number;
  status: BillStatus;
  customerName: string | null;
  serviceFeePercent: number;
  notes: string | null;
  openedBy: number | null;
  orders: Order[];
  /** Pedidos que ainda não foram entregues à mesa (impedem o pagamento). */
  pendingOrderIds: number[];
  totals: BillTotals;
  openedAt: string;
  closedAt: string | null;
}

type Row = Record<string, any>;

export class BillsService {
  constructor(
    private readonly db: Database,
    private readonly deps: { tables: TablesService; orders: OrdersService; receivables: ReceivablesService },
  ) {}

  list(input: z.input<typeof billFiltersSchema> = {}): Bill[] {
    const f = billFiltersSchema.parse(input);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (f.status) {
      where.push("b.status = ?");
      params.push(f.status);
    }
    if (f.tableId) {
      where.push("b.table_id = ?");
      params.push(f.tableId);
    }
    if (f.date) {
      where.push("substr(b.opened_at, 1, 10) = ?");
      params.push(f.date);
    }
    const rows = this.db
      .prepare(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY b.id DESC`)
      .all(...params) as Row[];
    return rows.map((r) => this.toBill(r));
  }

  get(id: number): Bill {
    const row = this.db.prepare(`${SELECT} WHERE b.id = ?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Conta", id);
    return this.toBill(row);
  }

  /** Conta aberta da mesa (a "comanda" atual). */
  getOpenByTable(tableId: number): Bill {
    const table = this.deps.tables.get(tableId);
    if (!table.openBillId) throw new AppError(`Mesa ${table.number} não tem conta aberta`, 404);
    return this.get(table.openBillId);
  }

  /** Abre a conta antes do primeiro pedido (clientes sentaram). */
  open(tableId: number, input: z.input<typeof openBillSchema> = {}, userId: number | null = null): Bill {
    const data = openBillSchema.parse(input);
    return transaction(this.db, () => this.get(this.deps.tables.openBill(tableId, data, userId)));
  }

  update(id: number, input: z.input<typeof updateBillSchema>): Bill {
    const d = updateBillSchema.parse(input);
    const bill = this.assertOpen(id);
    this.db
      .prepare(
        "UPDATE table_bills SET customer_name = ?, service_fee_percent = ?, discount_cents = ?, notes = ? WHERE id = ?",
      )
      .run(
        d.customerName === undefined ? bill.customerName : d.customerName,
        d.serviceFeePercent ?? bill.serviceFeePercent,
        d.discountCents ?? bill.totals.discountCents,
        d.notes === undefined ? bill.notes : d.notes,
        id,
      );
    return this.get(id);
  }

  /**
   * Paga a conta e libera a mesa.
   * - Todos os pedidos precisam estar entregues (ou cancelados).
   * - Os pagamentos precisam somar exatamente o total (pode dividir entre formas).
   * - Os pedidos viram "fechado" e é gerada uma conta a receber por pagamento.
   * - Se não há nada a pagar (todos os pedidos cancelados), a conta é cancelada
   *   e a mesa liberada sem pagamento.
   */
  close(id: number, input: z.input<typeof closeBillSchema>): { bill: Bill; receivables: Receivable[] } {
    const d = closeBillSchema.parse(input);
    return transaction(this.db, () => {
      let bill = this.assertOpen(id);
      if (bill.pendingOrderIds.length) {
        throw new ConflictError(
          `A mesa ${bill.tableNumber} ainda tem pedidos não entregues: ` +
            bill.pendingOrderIds.map((o) => `#${o}`).join(", ") +
            ". Entregue ou cancele antes de fechar a conta",
        );
      }
      if (d.discountCents !== undefined) {
        this.db.prepare("UPDATE table_bills SET discount_cents = ? WHERE id = ?").run(d.discountCents, id);
        bill = this.get(id);
      }
      if (bill.totals.totalCents < 0) throw new AppError("Desconto maior que o valor da conta");

      const now = nowIso();
      const nothingToPay = bill.totals.subtotalCents === 0;
      if (nothingToPay && d.payments.length) {
        throw new AppError("A conta não tem nada a pagar; feche sem pagamentos");
      }
      if (!nothingToPay) assertPaymentsMatch(d.payments, bill.totals.totalCents, bill.customerName);

      for (const o of bill.orders) {
        if (o.status === "entregue") this.deps.orders.markClosed(o.id, now);
        // Pedido aberto sem nenhum item (lançado por engano): é cancelado junto.
        else if (o.status === "aberto" && o.items.length === 0) this.deps.orders.markCanceled(o.id, "Pedido vazio", now);
      }

      this.db
        .prepare("UPDATE table_bills SET status = ?, closed_at = ? WHERE id = ?")
        .run(nothingToPay ? "cancelada" : "paga", now, id);
      this.deps.tables.writeStatus(bill.tableId, "livre");

      const receivables = d.payments.map((p) =>
        this.deps.receivables.createFromSale({
          description: `Mesa ${bill.tableNumber} - conta #${id}`,
          billId: id,
          paymentMethod: p.method,
          amountCents: p.amountCents,
          customerName: bill.customerName,
          dueDate: p.dueDate,
        }),
      );
      return { bill: this.get(id), receivables };
    });
  }

  private assertOpen(id: number): Bill {
    const bill = this.get(id);
    if (bill.status !== "aberta") throw new ConflictError(`Conta #${id} já está "${bill.status}"`);
    return bill;
  }

  private toBill(r: Row): Bill {
    const orders = this.deps.orders.list({ billId: r.id }).reverse(); // mais antigo primeiro
    const valid = orders.filter((o) => o.status !== "cancelado");
    const subtotalCents = valid.reduce((sum, o) => sum + o.totals.subtotalCents, 0);
    const serviceFeeCents = Math.round((subtotalCents * r.service_fee_percent) / 100);
    return {
      id: r.id,
      tableId: r.table_id,
      tableNumber: r.table_number,
      status: r.status,
      customerName: r.customer_name,
      serviceFeePercent: r.service_fee_percent,
      notes: r.notes,
      openedBy: r.opened_by,
      orders,
      // Pedidos com algum item ainda não entregue (pedido vazio não conta).
      pendingOrderIds: valid
        .filter((o) => o.items.length > 0 && o.status !== "entregue" && o.status !== "fechado")
        .map((o) => o.id),
      totals: {
        subtotalCents,
        serviceFeeCents,
        discountCents: r.discount_cents,
        totalCents: subtotalCents + serviceFeeCents - r.discount_cents,
      },
      openedAt: r.opened_at,
      closedAt: r.closed_at,
    };
  }
}

const SELECT = "SELECT b.*, t.number AS table_number FROM table_bills b JOIN tables t ON t.id = b.table_id";
