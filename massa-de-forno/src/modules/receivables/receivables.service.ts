import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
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

/** Lista de pagamentos usada para fechar um pedido de balcão/delivery ou uma conta de mesa. */
export const paymentsSchema = z.array(
  z.object({
    method: z.enum(PAYMENT_METHODS),
    amountCents: positiveCents,
    dueDate: dateOnly.optional(), // para "fiado"/"outros": quando o cliente vai pagar
  }),
);
export type PaymentInput = z.infer<typeof paymentsSchema>[number];

/** Confere se os pagamentos fecham exatamente o total e se cada forma tem o que precisa. */
export function assertPaymentsMatch(payments: PaymentInput[], totalCents: number, customerName: string | null): void {
  const paid = payments.reduce((sum, p) => sum + p.amountCents, 0);
  if (paid !== totalCents) {
    throw new AppError(`Pagamentos somam ${paid} centavos, mas o total é ${totalCents}`);
  }
  if (payments.some((p) => p.method === "fiado") && !customerName) {
    throw new AppError("Para pagamento fiado, informe o nome do cliente");
  }
  if (payments.some((p) => p.method === "outros" && !p.dueDate)) {
    throw new AppError('Pagamento "outros" exige dueDate');
  }
}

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
  billId: number | null;
  tabId: number | null;
  customerId: number | null;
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
   * Cria a conta a receber de uma venda: pagamento de um pedido de balcão/delivery
   * (orderId) ou de uma conta de mesa (billId). Dinheiro/Pix já nascem
   * recebidos; cartão e fiado ficam pendentes até a data prevista.
   */
  createFromSale(params: {
    description: string;
    orderId?: number;
    billId?: number;
    tabId?: number | null;
    customerId?: number | null;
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
        `INSERT INTO receivables (description, order_id, bill_id, tab_id, customer_id, payment_method, amount_cents, due_date,
                                  status, received_at, customer_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.description,
        params.orderId ?? null,
        params.billId ?? null,
        params.tabId ?? null,
        params.customerId ?? null,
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
    billId: r.bill_id,
    tabId: r.tab_id,
    customerId: r.customer_id,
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
