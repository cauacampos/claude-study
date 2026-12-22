import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.js";
import { addDays, nowIso, today } from "../../shared/dates.js";
import { dateOnly, positiveCents } from "../../shared/validation.js";
import type { PaymentMethodsService } from "../payment-methods/payment-methods.service.js";
import type { CashService } from "../cash/cash.service.js";
import type { AuditService } from "../audit/audit.service.js";
import { type AuthUser, isAdmin } from "../../shared/auth.js";

/** Tamanho máximo do motivo do cancelamento (a tela usa o mesmo). */
export const RECEIVABLE_CANCEL_REASON_MAX = 200;

/** Cancelar conta a receber: só dono/gerente, sempre com motivo. */
export const cancelReceivableSchema = z.object({
  reason: z
    .string({ error: "Informe o motivo do cancelamento" })
    .trim()
    .min(1, "Informe o motivo do cancelamento")
    .max(RECEIVABLE_CANCEL_REASON_MAX, `Motivo com no máximo ${RECEIVABLE_CANCEL_REASON_MAX} caracteres`),
});

/**
 * Lista de pagamentos usada para fechar um pedido de balcão/delivery ou uma conta de mesa.
 * `method` é o código de uma forma de pagamento cadastrada (ver /payment-methods).
 */
export const paymentsSchema = z.array(
  z.object({
    method: z.string().trim().min(1),
    amountCents: positiveCents,
    dueDate: dateOnly.optional(), // para fiado/"outros": quando o cliente vai pagar
  }),
);
export type PaymentInput = z.infer<typeof paymentsSchema>[number];

export const createReceivableSchema = z.object({
  description: z.string().trim().min(1),
  paymentMethod: z.string().trim().min(1),
  amountCents: positiveCents,
  dueDate: dateOnly,
  customerName: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

/** Recebimento. `paymentMethod` informado = o cliente pagou no caixa (ex.: quitou o fiado em dinheiro). */
export const receiveSchema = z.object({
  paymentMethod: z.string().trim().min(1).optional(),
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
  paymentMethod: string;
  /** Valor bruto pago pelo cliente. */
  amountCents: number;
  /** Taxa da forma de pagamento (maquininha, app). */
  feeCents: number;
  /** O que de fato entra: bruto - taxa. */
  netCents: number;
  cashSessionId: number | null;
  dueDate: string;
  status: "pendente" | "recebida" | "cancelada";
  overdue: boolean;
  receivedAt: string | null;
  customerName: string | null;
  notes: string | null;
  /** Cancelamento: quem (id do usuário), quando e por quê. */
  canceledBy: number | null;
  canceledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export class ReceivablesService {
  constructor(
    private readonly db: Database,
    private readonly deps: { paymentMethods: PaymentMethodsService; cash: CashService; audit: AuditService },
  ) {}

  /**
   * Confere se os pagamentos fecham exatamente o total e se cada forma de
   * pagamento existe, está ativa e tem o que precisa (cliente no fiado, data
   * quando a forma não tem prazo fixo).
   */
  assertPayments(payments: PaymentInput[], totalCents: number, customerName: string | null): void {
    const paid = payments.reduce((sum, p) => sum + p.amountCents, 0);
    if (paid !== totalCents) {
      throw new AppError(`Pagamentos somam ${paid} centavos, mas o total é ${totalCents}`);
    }
    for (const p of payments) {
      const m = this.deps.paymentMethods.usable(p.method);
      if (m.requiresCustomer && !customerName) {
        throw new AppError(`Para pagamento "${m.name}", informe o nome do cliente`);
      }
      if (m.settlementDays === null && !p.dueDate) {
        throw new AppError(`Pagamento "${m.name}" exige dueDate`);
      }
    }
  }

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
    const method = this.deps.paymentMethods.usable(d.paymentMethod);
    // Fiado sem nome: ninguém saberia de quem cobrar.
    if (method.requiresCustomer && !d.customerName) {
      throw new AppError(`Para "${method.name}", informe o nome do cliente`);
    }
    const fee = this.deps.paymentMethods.feeFor(method, d.amountCents);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO receivables (description, payment_method, amount_cents, fee_cents, net_cents, due_date, customer_name,
           notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.description,
        method.code,
        d.amountCents,
        fee,
        d.amountCents - fee,
        d.dueDate,
        d.customerName ?? null,
        d.notes ?? null,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid));
  }

  /**
   * Cria a conta a receber de uma venda: pagamento de um pedido de balcão/delivery
   * (orderId) ou de uma conta de mesa (billId). Formas com prazo 0 (dinheiro,
   * Pix) já nascem recebidas; cartão e fiado ficam pendentes até a data
   * prevista. Todo pagamento entra no caixa aberto (sem caixa, é recusado).
   */
  createFromSale(params: {
    description: string;
    orderId?: number;
    billId?: number;
    tabId?: number | null;
    customerId?: number | null;
    paymentMethod: string;
    amountCents: number;
    customerName: string | null;
    dueDate?: string;
  }): Receivable {
    return transaction(this.db, () => {
      const method = this.deps.paymentMethods.usable(params.paymentMethod);
      const days = method.settlementDays;
      const dueDate = params.dueDate ?? addDays(today(), days ?? 0);
      const receivedNow = days === 0;
      const fee = this.deps.paymentMethods.feeFor(method, params.amountCents);
      const sessionId = this.deps.cash.requireOpen().id;
      const now = nowIso();
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO receivables (description, order_id, bill_id, tab_id, customer_id, payment_method, amount_cents,
                                  fee_cents, net_cents, cash_session_id, due_date,
                                  status, received_at, customer_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.description,
          params.orderId ?? null,
          params.billId ?? null,
          params.tabId ?? null,
          params.customerId ?? null,
          method.code,
          params.amountCents,
          fee,
          params.amountCents - fee,
          sessionId,
          dueDate,
          receivedNow ? "recebida" : "pendente",
          receivedNow ? now : null,
          params.customerName,
          now,
          now,
        );
      const id = Number(lastInsertRowid);
      this.deps.cash.registerEntry({
        type: "venda",
        paymentMethod: method.code,
        amountCents: params.amountCents,
        description: params.description,
        receivableId: id,
      });
      return this.get(id);
    });
  }

  /**
   * Dá baixa numa conta a receber.
   * - Sem `paymentMethod`: o dinheiro caiu na conta (ex.: repasse do cartão).
   * - Com `paymentMethod`: o cliente veio pagar (ex.: quitou o fiado). A forma
   *   e a taxa passam a ser as do pagamento real, e ele entra no caixa aberto.
   */
  receive(id: number, input: z.input<typeof receiveSchema> = {}): Receivable {
    const d = receiveSchema.parse(input);
    return transaction(this.db, () => {
      const r = this.get(id);
      if (r.status !== "pendente") throw new ConflictError(`Conta a receber ${id} está "${r.status}"`);
      const now = nowIso();
      if (d.paymentMethod) {
        const method = this.deps.paymentMethods.usable(d.paymentMethod);
        if (method.requiresCustomer) throw new AppError(`"${method.name}" não quita uma conta`);
        const fee = this.deps.paymentMethods.feeFor(method, r.amountCents);
        this.deps.cash.registerEntry({
          type: "recebimento",
          paymentMethod: method.code,
          amountCents: r.amountCents,
          description: `Recebimento: ${r.description}`,
          receivableId: id,
        });
        this.db
          .prepare("UPDATE receivables SET payment_method = ?, fee_cents = ?, net_cents = ? WHERE id = ?")
          .run(method.code, fee, r.amountCents - fee, id);
      }
      this.db
        .prepare("UPDATE receivables SET status = 'recebida', received_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, id);
      return this.get(id);
    });
  }

  /**
   * Cancela uma conta pendente (o valor não vai mais entrar: lançada por engano, fiado
   * perdoado). Só dono/gerente, com motivo; guarda quem, quando e por quê, e entra na trilha
   * com o valor e a forma de pagamento (sem o nome do cliente nem o motivo digitado).
   */
  cancel(id: number, input: z.input<typeof cancelReceivableSchema>, actor: AuthUser): Receivable {
    if (!isAdmin(actor)) throw new ForbiddenError("Só dono ou gerente cancela conta a receber");
    const { reason } = cancelReceivableSchema.parse(input);
    return transaction(this.db, () => {
      const r = this.get(id);
      if (r.status !== "pendente") throw new ConflictError(`Conta a receber ${id} está "${r.status}"`);
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE receivables SET status = 'cancelada', canceled_by = ?, canceled_at = ?, cancel_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'pendente'`,
        )
        .run(actor.id, now, reason, now, id);
      this.deps.audit.record({
        userId: actor.id,
        action: "recebivel.cancelar",
        entity: "recebivel",
        entityId: id,
        details: { amountCents: r.amountCents, paymentMethod: r.paymentMethod },
        at: now,
      });
      return this.get(id);
    });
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
    feeCents: r.fee_cents,
    netCents: r.net_cents,
    cashSessionId: r.cash_session_id,
    dueDate: r.due_date,
    status: r.status,
    overdue: r.status === "pendente" && r.due_date < today(),
    receivedAt: r.received_at,
    customerName: r.customer_name,
    notes: r.notes,
    canceledBy: r.canceled_by,
    canceledAt: r.canceled_at,
    cancelReason: r.cancel_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
