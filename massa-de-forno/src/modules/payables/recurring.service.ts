import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, NotFoundError } from "../../shared/errors.js";
import { nowIso, today } from "../../shared/dates.js";
import { positiveCents } from "../../shared/validation.js";
import { PAYABLE_CATEGORIES, type Payable, type PayablesService } from "./payables.service.js";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use o formato AAAA-MM");

export const createRecurringSchema = z
  .object({
    description: z.string().trim().min(1),
    supplierId: z.number().int().positive().optional(),
    category: z.enum(PAYABLE_CATEGORIES),
    amountCents: positiveCents,
    /** Dia do vencimento. Meses mais curtos vencem no último dia (31 = sempre o último dia). */
    dayOfMonth: z.number().int().min(1).max(31),
    startMonth: month.optional(), // padrão: mês atual
    endMonth: month.optional(),
    notes: z.string().trim().optional(),
  })
  .refine((d) => !d.endMonth || !d.startMonth || d.endMonth >= d.startMonth, {
    message: "endMonth não pode ser antes de startMonth",
    path: ["endMonth"],
  });

export const updateRecurringSchema = z.object({
  description: z.string().trim().min(1).optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  category: z.enum(PAYABLE_CATEGORIES).optional(),
  amountCents: positiveCents.optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  endMonth: month.nullable().optional(),
  notes: z.string().trim().optional(),
  active: z.boolean().optional(),
});

export const generateSchema = z.object({
  /** Primeiro mês a gerar (padrão: mês atual). */
  month: month.optional(),
  /** Quantos meses a partir dele (padrão 1, máximo 12). */
  months: z.number().int().min(1).max(12).default(1),
});

export interface RecurringPayable {
  id: number;
  description: string;
  supplierId: number | null;
  category: (typeof PAYABLE_CATEGORIES)[number];
  amountCents: number;
  dayOfMonth: number;
  startMonth: string;
  endMonth: string | null;
  active: boolean;
  notes: string | null;
  /** Último mês já gerado como conta a pagar. */
  lastGeneratedMonth: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

/** YYYY-MM somando N meses. */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Data de vencimento no mês, limitando o dia ao último dia do mês (31 em fevereiro -> 28/29). */
export function dueDateIn(ym: string, day: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/**
 * Contas recorrentes: modelos (aluguel, energia, salários...) que geram uma
 * conta a pagar por mês. Gerar é idempotente: cada modelo gera no máximo uma
 * conta por mês, então pode ser rodado quantas vezes quiser.
 */
export class RecurringPayablesService {
  constructor(
    private readonly db: Database,
    private readonly deps: { payables: PayablesService },
  ) {}

  list(filters: { includeInactive?: boolean } = {}): RecurringPayable[] {
    const where = filters.includeInactive ? "" : "WHERE active = 1";
    return (this.db.prepare(`SELECT * FROM recurring_payables ${where} ORDER BY day_of_month, id`).all() as Row[]).map(
      (r) => this.toRecurring(r),
    );
  }

  get(id: number): RecurringPayable {
    const row = this.db.prepare("SELECT * FROM recurring_payables WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Conta recorrente", id);
    return this.toRecurring(row);
  }

  create(input: z.input<typeof createRecurringSchema>): RecurringPayable {
    const d = createRecurringSchema.parse(input);
    const start = d.startMonth ?? today().slice(0, 7);
    if (d.endMonth && d.endMonth < start) throw new AppError("endMonth não pode ser antes de startMonth");
    if (d.supplierId) this.assertSupplier(d.supplierId);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO recurring_payables (description, supplier_id, category, amount_cents, day_of_month, start_month,
           end_month, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.description,
        d.supplierId ?? null,
        d.category,
        d.amountCents,
        d.dayOfMonth,
        start,
        d.endMonth ?? null,
        d.notes ?? null,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid));
  }

  /** Muda o modelo para os próximos meses; contas já geradas não mudam. */
  update(id: number, input: z.input<typeof updateRecurringSchema>): RecurringPayable {
    const d = updateRecurringSchema.parse(input);
    const c = this.get(id);
    if (d.supplierId) this.assertSupplier(d.supplierId);
    const endMonth = d.endMonth === undefined ? c.endMonth : d.endMonth;
    if (endMonth && endMonth < c.startMonth) throw new AppError("endMonth não pode ser antes de startMonth");
    this.db
      .prepare(
        `UPDATE recurring_payables SET description = ?, supplier_id = ?, category = ?, amount_cents = ?, day_of_month = ?,
           end_month = ?, notes = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        d.description ?? c.description,
        d.supplierId === undefined ? c.supplierId : d.supplierId,
        d.category ?? c.category,
        d.amountCents ?? c.amountCents,
        d.dayOfMonth ?? c.dayOfMonth,
        endMonth,
        d.notes ?? c.notes,
        (d.active ?? c.active) ? 1 : 0,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /** Gera as contas a pagar dos modelos ativos para o(s) mês(es). Devolve só as criadas agora. */
  generate(input: z.input<typeof generateSchema> = {}): Payable[] {
    const d = generateSchema.parse(input);
    const first = d.month ?? today().slice(0, 7);
    return transaction(this.db, () => {
      const created: Payable[] = [];
      for (let i = 0; i < d.months; i++) {
        const ym = addMonths(first, i);
        for (const r of this.list()) {
          if (ym < r.startMonth || (r.endMonth && ym > r.endMonth)) continue;
          const exists = this.db
            .prepare("SELECT 1 FROM payables WHERE recurring_id = ? AND reference_month = ?")
            .get(r.id, ym);
          if (exists) continue;
          created.push(
            this.deps.payables.create(
              {
                description: `${r.description} (${ym.slice(5)}/${ym.slice(0, 4)})`,
                supplierId: r.supplierId ?? undefined,
                category: r.category,
                amountCents: r.amountCents,
                dueDate: dueDateIn(ym, r.dayOfMonth),
                notes: r.notes ?? undefined,
              },
              { recurringId: r.id, referenceMonth: ym },
            ),
          );
        }
      }
      return created;
    });
  }

  private toRecurring(r: Row): RecurringPayable {
    const last = this.db
      .prepare("SELECT MAX(reference_month) AS m FROM payables WHERE recurring_id = ?")
      .get(r.id) as Row;
    return {
      id: r.id,
      description: r.description,
      supplierId: r.supplier_id,
      category: r.category,
      amountCents: r.amount_cents,
      dayOfMonth: r.day_of_month,
      startMonth: r.start_month,
      endMonth: r.end_month,
      active: r.active === 1,
      notes: r.notes,
      lastGeneratedMonth: last.m ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private assertSupplier(id: number): void {
    if (!this.db.prepare("SELECT 1 FROM suppliers WHERE id = ?").get(id)) throw new NotFoundError("Fornecedor", id);
  }
}
