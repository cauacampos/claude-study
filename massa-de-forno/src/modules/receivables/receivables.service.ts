import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { ConflictError, NotFoundError } from "../../shared/errors.js";
import { addDays, nowIso, today } from "../../shared/dates.js";
import { dateOnly, positiveCents } from "../../shared/validation.js";

export const PAYMENT_METHODS = ["dinheiro", "pix", "cartao_debito", "cartao_credito", "fiado", "outros"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Quantos dias cada forma de pagamento leva para cair na conta.
 * Dinheiro e Pix caem na hora (conta já nasce "recebida").
 * Ajuste conforme o contrato com a maquininha.
 */
export const SETTLEMENT_DAYS: Record<PaymentMethod, number | null> = {
  dinheiro: 0,
  pix: 0,
  cartao_debito: 1,
  cartao_credito: 30,
  fiado: 30, // cliente "pendura" a conta; prazo padrão
  outros: null, // exige data informada
};

export const createReceivableSchema = z.object({
  description: z.string().trim().min(1),
  paymentMethod: z.enum(PAYMENT_METHODS),
  amountCents: positiveCents,
  dueDate: dateOnly,
  customerName: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export const receivableFiltersSchema = z.object({
  status: z.enum(["pendente", "recebida", "cancelada", "vencida"]).optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
});

export interface Receivable {
  id: number;
  description: string;
  orderId: number | null;
  paymentMethod: PaymentMethod;
  amountCents: number;
  dueDate: string;
  status: "pendente" | "recebida" | "cancelada";
  overdue: boolean;
  receivedAt: string | null;
  customerName: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export class ReceivablesService {
  constructor(private readonly db: Database) {}

  list(input: z.input<typeof receivableFiltersSchema> = {}): Receivable[] {
    const f = receivableFiltersSchema.parse(input);
    const where: string[] = [];
    const params: string[] = [];
    if (f.status === "vencida") {
      where.push("status = 'pendente' AND due_date < ?");
      params.push(today());
    } else if (f.status) {
      where.push("status = ?");
      params.push(f.status);
    }
    if (f.from) {
      where.push("due_date >= ?");
      params.push(f.from);
    }
    if (f.to) {
      where.push("due_date <= ?");
      params.push(f.to);
    }
    const rows = this.db
      .prepare(`SELECT * FROM receivables ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY due_date, id`)
      .all(...params) as Row[];
    return rows.map(toReceivable);
  }

  get(id: number): Receivable {
    const row = this.db.prepare("SELECT * FROM receivables WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Conta a receber", id);
    return toReceivable(row);
  }

  /** Lançamento manual (ex.: encomenda de evento, venda fora do salão). */
  create(input: z.input<typeof createReceivableSchema>): Receivable {
    const d = createReceivableSchema.parse(input);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO receivables (description, payment_method, amount_cents, due_date, customer_name, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(d.description, d.paymentMethod, d.amountCents, d.dueDate, d.customerName ?? null, d.notes ?? null, now, now);
    return this.get(Number(lastInsertRowid));
  }

  /**
   * Cria a conta a receber de um pagamento de pedido. Dinheiro/Pix já nascem
   * recebidos; cartão e fiado ficam pendentes até a data prevista.
   */
  createFromOrderPayment(params: {
    orderId: number;
    paymentMethod: PaymentMethod;
    amountCents: number;
    customerName: string | null;
    dueDate?: string;
  }): Receivable {
    const days = SETTLEMENT_DAYS[params.paymentMethod];
    const dueDate = params.dueDate ?? addDays(today(), days ?? 0);
    const receivedNow = days === 0;
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO receivables (description, order_id, payment_method, amount_cents, due_date, status, received_at, customer_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `Pedido #${params.orderId}`,
        params.orderId,
        params.paymentMethod,
        params.amountCents,
        dueDate,
        receivedNow ? "recebida" : "pendente",
        receivedNow ? now : null,
        params.customerName,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid));
  }

  receive(id: number): Receivable {
    const r = this.get(id);
    if (r.status !== "pendente") throw new ConflictError(`Conta a receber ${id} está "${r.status}"`);
    const now = nowIso();
    this.db.prepare("UPDATE receivables SET status = 'recebida', received_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    return this.get(id);
  }

  cancel(id: number): Receivable {
    const r = this.get(id);
    if (r.status !== "pendente") throw new ConflictError(`Conta a receber ${id} está "${r.status}"`);
    this.db.prepare("UPDATE receivables SET status = 'cancelada', updated_at = ? WHERE id = ?").run(nowIso(), id);
    return this.get(id);
  }
}

function toReceivable(r: Row): Receivable {
  return {
    id: r.id,
    description: r.description,
    orderId: r.order_id,
    paymentMethod: r.payment_method,
    amountCents: r.amount_cents,
    dueDate: r.due_date,
    status: r.status,
    overdue: r.status === "pendente" && r.due_date < today(),
    receivedAt: r.received_at,
    customerName: r.customer_name,
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
