import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.js";
import { type AuthUser, isAdmin } from "../../shared/auth.js";
import { AuditService } from "../audit/audit.service.js";
import type { CashService } from "../cash/cash.service.js";
import { localParts, nowIso, today } from "../../shared/dates.js";
import { dateOnly, positiveCents } from "../../shared/validation.js";

export const PAYABLE_CATEGORIES = [
  "fornecedor",
  "aluguel",
  "energia",
  "agua",
  "gas",
  "salario",
  "imposto",
  "manutencao",
  "outros",
] as const;

export const createPayableSchema = z.object({
  description: z.string().trim().min(1),
  supplier: z.string().trim().optional(),
  /** Fornecedor cadastrado: preenche o nome do fornecedor automaticamente. */
  supplierId: z.number().int().positive().optional(),
  category: z.enum(PAYABLE_CATEGORIES),
  amountCents: positiveCents,
  dueDate: dateOnly,
  notes: z.string().trim().optional(),
});

/** Tamanho máximo do motivo do cancelamento (a tela usa o mesmo). */
export const PAYABLE_CANCEL_REASON_MAX = 200;

/** Cancelar conta a pagar: só dono/gerente, sempre com motivo. */
export const cancelPayableSchema = z.object({
  reason: z
    .string({ error: "Informe o motivo do cancelamento" })
    .trim()
    .min(1, "Informe o motivo do cancelamento")
    .max(PAYABLE_CANCEL_REASON_MAX, `Motivo com no máximo ${PAYABLE_CANCEL_REASON_MAX} caracteres`),
});

export const updatePayableSchema = createPayableSchema.partial();

/** Como a conta foi paga. "dinheiro_caixa" sai da gaveta do caixa aberto (sangria). */
export const PAYABLE_PAY_METHODS = ["pix", "boleto", "transferencia", "cartao", "dinheiro_caixa", "dinheiro", "outros"] as const;
export const PAYABLE_PAY_LIMITS = { reference: 100, notes: 300 } as const;

/**
 * Quitar conta: forma obrigatória; valor pago (padrão: o da conta; maior = juros/multa, menor =
 * desconto), data real (padrão: hoje; não pode ser futura), comprovante e observação opcionais.
 */
export const payPayableSchema = z.object({
  method: z.enum(PAYABLE_PAY_METHODS, { error: "Informe a forma de pagamento" }),
  paidAmountCents: positiveCents.optional(),
  paidDate: dateOnly.optional(),
  reference: z.string().trim().max(PAYABLE_PAY_LIMITS.reference, `Comprovante com no máximo ${PAYABLE_PAY_LIMITS.reference} caracteres`).optional(),
  notes: z.string().trim().max(PAYABLE_PAY_LIMITS.notes, `Observação com no máximo ${PAYABLE_PAY_LIMITS.notes} caracteres`).optional(),
});

export const payableFiltersSchema = z.object({
  status: z.enum(["pendente", "paga", "cancelada", "vencida"]).optional(),
  category: z.enum(PAYABLE_CATEGORIES).optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  /** Pela data real do pagamento (contas pagas). */
  paidFrom: dateOnly.optional(),
  paidTo: dateOnly.optional(),
});

/** Detalhes da quitação (só em conta paga). */
export interface PayablePayment {
  method: (typeof PAYABLE_PAY_METHODS)[number] | null;
  /** Quem registrou o pagamento. */
  paidBy: number | null;
  paidByName: string | null;
  paidAmountCents: number;
  /** Valor pago - valor da conta: positivo = juros/multa, negativo = desconto. */
  adjustmentCents: number;
  /** Dia em que foi pago de fato (YYYY-MM-DD). */
  paidDate: string;
  /** Dias depois do vencimento (negativo = pago antes). */
  daysLate: number;
  reference: string | null;
  notes: string | null;
  /** Saída registrada no caixa (pago com dinheiro da gaveta). */
  cashMovementId: number | null;
  cashSessionId: number | null;
}

export interface Payable {
  id: number;
  description: string;
  supplier: string | null;
  supplierId: number | null;
  /** Pedido de compra que gerou a conta (recebimento de mercadoria). */
  purchaseOrderId: number | null;
  /** Conta recorrente que gerou esta conta, e o mês de referência (YYYY-MM). */
  recurringId: number | null;
  referenceMonth: string | null;
  category: (typeof PAYABLE_CATEGORIES)[number];
  amountCents: number;
  dueDate: string;
  status: "pendente" | "paga" | "cancelada";
  /** Calculado: pendente e com vencimento anterior a hoje. */
  overdue: boolean;
  paidAt: string | null;
  /** Detalhes do pagamento; null se não foi paga. */
  payment: PayablePayment | null;
  notes: string | null;
  /** Cancelamento: quem (id do usuário), quando e por quê. */
  canceledBy: number | null;
  canceledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

/** Conta com o nome de quem pagou e o caixa da saída (se foi com dinheiro da gaveta). */
const SELECT = `SELECT p.*, u.name AS paid_by_name, cm.session_id AS cash_session_id
  FROM payables p
  LEFT JOIN users u ON u.id = p.paid_by
  LEFT JOIN cash_movements cm ON cm.id = p.cash_movement_id`;

/** Dias entre duas datas YYYY-MM-DD (b - a). */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export class PayablesService {
  private readonly audit: AuditService;
  private readonly cash: CashService | null;

  constructor(
    private readonly db: Database,
    deps: { audit?: AuditService; cash?: CashService } = {},
  ) {
    this.audit = deps.audit ?? new AuditService(db);
    this.cash = deps.cash ?? null;
  }

  list(input: z.input<typeof payableFiltersSchema> = {}): Payable[] {
    const f = payableFiltersSchema.parse(input);
    const where: string[] = [];
    const params: string[] = [];
    if (f.status === "vencida") {
      where.push("p.status = 'pendente' AND p.due_date < ?");
      params.push(today());
    } else if (f.status) {
      where.push("p.status = ?");
      params.push(f.status);
    }
    if (f.category) {
      where.push("p.category = ?");
      params.push(f.category);
    }
    if (f.from) {
      where.push("p.due_date >= ?");
      params.push(f.from);
    }
    if (f.to) {
      where.push("p.due_date <= ?");
      params.push(f.to);
    }
    if (f.paidFrom) {
      where.push("p.paid_date >= ?");
      params.push(f.paidFrom);
    }
    if (f.paidTo) {
      where.push("p.paid_date <= ?");
      params.push(f.paidTo);
    }
    // Contas pagas: a mais recente primeiro (pela data real do pagamento).
    const order = f.status === "paga" ? "p.paid_date DESC, p.paid_at DESC, p.id DESC" : "p.due_date, p.id";
    const rows = this.db
      .prepare(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order}`)
      .all(...params) as Row[];
    return rows.map(toPayable);
  }

  get(id: number): Payable {
    const row = this.db.prepare(`${SELECT} WHERE p.id = ?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Conta a pagar", id);
    return toPayable(row);
  }

  create(input: z.input<typeof createPayableSchema>, refs: { purchaseOrderId?: number; recurringId?: number; referenceMonth?: string } = {}): Payable {
    const d = createPayableSchema.parse(input);
    const supplier = d.supplierId ? this.supplierName(d.supplierId) : (d.supplier ?? null);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO payables (description, supplier, supplier_id, purchase_order_id, recurring_id, reference_month,
           category, amount_cents, due_date, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.description,
        supplier,
        d.supplierId ?? null,
        refs.purchaseOrderId ?? null,
        refs.recurringId ?? null,
        refs.referenceMonth ?? null,
        d.category,
        d.amountCents,
        d.dueDate,
        d.notes ?? null,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid));
  }

  update(id: number, input: z.input<typeof updatePayableSchema>): Payable {
    const d = updatePayableSchema.parse(input);
    const current = this.assertPending(id);
    const supplierId = d.supplierId ?? current.supplierId;
    this.db
      .prepare(
        `UPDATE payables SET description = ?, supplier = ?, supplier_id = ?, category = ?, amount_cents = ?, due_date = ?,
           notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        d.description ?? current.description,
        d.supplierId ? this.supplierName(d.supplierId) : (d.supplier ?? current.supplier),
        supplierId,
        d.category ?? current.category,
        d.amountCents ?? current.amountCents,
        d.dueDate ?? current.dueDate,
        d.notes ?? current.notes,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /**
   * Quita a conta com os detalhes da transação (forma, valor e data reais, comprovante, quem).
   * Pago com dinheiro do caixa: exige caixa aberto e sai da gaveta como sangria (não pode passar
   * do dinheiro que há nela). Entra na trilha (`pagavel.pagar`).
   */
  pay(id: number, input: z.input<typeof payPayableSchema>, actor?: AuthUser): Payable {
    const d = payPayableSchema.parse(input);
    return transaction(this.db, () => {
      const p = this.assertPending(id);
      const paidDate = d.paidDate ?? today();
      if (paidDate > today()) throw new AppError("A data do pagamento não pode ser no futuro");
      const amount = d.paidAmountCents ?? p.amountCents;
      let movementId: number | null = null;
      if (d.method === "dinheiro_caixa") {
        if (!this.cash) throw new AppError("Caixa indisponível");
        const session = this.cash.withdraw(
          // Descrição neutra: o caixa vê as movimentações da gaveta, e o texto da conta pode ter
          // nome e salário de funcionário (só a gestão vê as contas a pagar).
          { amountCents: amount, description: `Pagamento de conta a pagar #${id}` },
          actor?.id ?? null,
        );
        movementId = session.movements.at(-1)?.id ?? null;
      }
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE payables SET status = 'paga', paid_at = ?, paid_method = ?, paid_by = ?, paid_amount_cents = ?, paid_date = ?,
             payment_reference = ?, payment_notes = ?, cash_movement_id = ?, updated_at = ?
           WHERE id = ? AND status = 'pendente'`,
        )
        .run(now, d.method, actor?.id ?? null, amount, paidDate, d.reference || null, d.notes || null, movementId, now, id);
      this.audit.record({
        userId: actor?.id ?? null,
        action: "pagavel.pagar",
        entity: "pagavel",
        entityId: id,
        details: {
          amountCents: p.amountCents,
          paidAmountCents: amount,
          method: d.method,
          paidDate,
          ...(movementId ? { cashMovementId: movementId } : {}),
          category: p.category,
          ...(p.supplierId ? { supplierId: p.supplierId } : {}),
        },
        at: now,
      });
      return this.get(id);
    });
  }

  /**
   * Cancela uma conta pendente (lançada por engano, em duplicidade). Só dono/gerente, com
   * motivo; guarda quem, quando e por quê, e entra na trilha com o valor, a categoria e o id do
   * fornecedor (sem nome do fornecedor nem o motivo digitado).
   */
  cancel(id: number, input: z.input<typeof cancelPayableSchema>, actor: AuthUser): Payable {
    if (!isAdmin(actor)) throw new ForbiddenError("Só dono ou gerente cancela conta a pagar");
    const { reason } = cancelPayableSchema.parse(input);
    return transaction(this.db, () => {
      const p = this.assertPending(id);
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE payables SET status = 'cancelada', canceled_by = ?, canceled_at = ?, cancel_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'pendente'`,
        )
        .run(actor.id, now, reason, now, id);
      this.audit.record({
        userId: actor.id,
        action: "pagavel.cancelar",
        entity: "pagavel",
        entityId: id,
        details: { amountCents: p.amountCents, category: p.category, ...(p.supplierId ? { supplierId: p.supplierId } : {}) },
        at: now,
      });
      return this.get(id);
    });
  }

  private supplierName(supplierId: number): string {
    const row = this.db.prepare("SELECT name FROM suppliers WHERE id = ?").get(supplierId) as Row | undefined;
    if (!row) throw new NotFoundError("Fornecedor", supplierId);
    return row.name;
  }

  private assertPending(id: number): Payable {
    const p = this.get(id);
    if (p.status !== "pendente") throw new ConflictError(`Conta a pagar ${id} está "${p.status}"`);
    return p;
  }
}

function toPayable(r: Row): Payable {
  return {
    id: r.id,
    description: r.description,
    supplier: r.supplier,
    supplierId: r.supplier_id,
    purchaseOrderId: r.purchase_order_id,
    recurringId: r.recurring_id,
    referenceMonth: r.reference_month,
    category: r.category,
    amountCents: r.amount_cents,
    dueDate: r.due_date,
    status: r.status,
    overdue: r.status === "pendente" && r.due_date < today(),
    paidAt: r.paid_at,
    payment:
      r.status === "paga"
        ? {
            method: r.paid_method,
            paidBy: r.paid_by,
            paidByName: r.paid_by_name ?? null,
            paidAmountCents: r.paid_amount_cents ?? r.amount_cents,
            adjustmentCents: (r.paid_amount_cents ?? r.amount_cents) - r.amount_cents,
            paidDate: r.paid_date ?? (r.paid_at ? localParts(r.paid_at).date : r.due_date),
            daysLate: daysBetween(r.due_date, r.paid_date ?? (r.paid_at ? localParts(r.paid_at).date : r.due_date)),
            reference: r.payment_reference,
            notes: r.payment_notes,
            cashMovementId: r.cash_movement_id,
            cashSessionId: r.cash_session_id ?? null,
          }
        : null,
    notes: r.notes,
    canceledBy: r.canceled_by,
    canceledAt: r.canceled_at,
    cancelReason: r.cancel_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
