import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.js";
import { type AuthUser, isAdmin } from "../../shared/auth.js";
import { AuditService } from "../audit/audit.service.js";
import { nowIso, today } from "../../shared/dates.js";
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

export const payableFiltersSchema = z.object({
  status: z.enum(["pendente", "paga", "cancelada", "vencida"]).optional(),
  category: z.enum(PAYABLE_CATEGORIES).optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
});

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
  notes: string | null;
  /** Cancelamento: quem (id do usuário), quando e por quê. */
  canceledBy: number | null;
  canceledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export class PayablesService {
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    deps: { audit?: AuditService } = {},
  ) {
    this.audit = deps.audit ?? new AuditService(db);
  }

  list(input: z.input<typeof payableFiltersSchema> = {}): Payable[] {
    const f = payableFiltersSchema.parse(input);
    const where: string[] = [];
    const params: string[] = [];
    if (f.status === "vencida") {
      where.push("status = 'pendente' AND due_date < ?");
      params.push(today());
    } else if (f.status) {
      where.push("status = ?");
      params.push(f.status);
    }
    if (f.category) {
      where.push("category = ?");
      params.push(f.category);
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
      .prepare(`SELECT * FROM payables ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY due_date, id`)
      .all(...params) as Row[];
    return rows.map(toPayable);
  }

  get(id: number): Payable {
    const row = this.db.prepare("SELECT * FROM payables WHERE id = ?").get(id) as Row | undefined;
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

  pay(id: number): Payable {
    this.assertPending(id);
    const now = nowIso();
    this.db.prepare("UPDATE payables SET status = 'paga', paid_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    return this.get(id);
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
    notes: r.notes,
    canceledBy: r.canceled_by,
    canceledAt: r.canceled_at,
    cancelReason: r.cancel_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
