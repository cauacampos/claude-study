import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";

const digits = (v: string) => v.replace(/\D/g, "");

export const createSupplierSchema = z.object({
  name: z.string().trim().min(1),
  /** CNPJ (14 dígitos) ou CPF (11); pontuação é ignorada. */
  document: z
    .string()
    .transform(digits)
    .refine((d) => d.length === 11 || d.length === 14, "CPF ou CNPJ inválido")
    .optional(),
  contactName: z.string().trim().optional(),
  phone: z
    .string()
    .transform(digits)
    .refine((d) => d.length >= 10 && d.length <= 13, "Telefone inválido")
    .optional(),
  email: z.email().optional(),
  paymentTermDays: z.number().int().nonnegative().default(0),
  leadTimeDays: z.number().int().nonnegative().default(1),
  notes: z.string().trim().optional(),
});

export const updateSupplierSchema = createSupplierSchema
  .omit({ paymentTermDays: true, leadTimeDays: true })
  .partial()
  .extend({
    paymentTermDays: z.number().int().nonnegative().optional(),
    leadTimeDays: z.number().int().nonnegative().optional(),
    active: z.boolean().optional(),
  });

export interface Supplier {
  id: number;
  name: string;
  document: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  /** Prazo de pagamento em dias: a conta a pagar vence no recebimento + prazo. */
  paymentTermDays: number;
  /** Prazo de entrega em dias: usado na previsão do pedido de compra. */
  leadTimeDays: number;
  notes: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Último preço pago por insumo a este fornecedor. */
export interface SupplierPrice {
  ingredientId: number;
  ingredientName: string;
  unit: string;
  unitPriceCents: number;
  purchaseOrderId: number;
  receivedAt: string;
}

type Row = Record<string, any>;

function toSupplier(r: Row): Supplier {
  return {
    id: r.id,
    name: r.name,
    document: r.document,
    contactName: r.contact_name,
    phone: r.phone,
    email: r.email,
    paymentTermDays: r.payment_term_days,
    leadTimeDays: r.lead_time_days,
    notes: r.notes,
    active: r.active === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class SuppliersService {
  constructor(private readonly db: Database) {}

  list(filters: { q?: string; includeInactive?: boolean } = {}): Supplier[] {
    const where: string[] = [];
    const params: string[] = [];
    if (!filters.includeInactive) where.push("active = 1");
    if (filters.q?.trim()) {
      where.push("name LIKE ?");
      params.push(`%${filters.q.trim()}%`);
    }
    return (
      this.db
        .prepare(`SELECT * FROM suppliers ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY name`)
        .all(...params) as Row[]
    ).map(toSupplier);
  }

  get(id: number): Supplier {
    const row = this.db.prepare("SELECT * FROM suppliers WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Fornecedor", id);
    return toSupplier(row);
  }

  create(input: z.input<typeof createSupplierSchema>): Supplier {
    const d = createSupplierSchema.parse(input);
    this.ensureUniqueName(d.name);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO suppliers (name, document, contact_name, phone, email, payment_term_days, lead_time_days, notes,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.name,
        d.document ?? null,
        d.contactName ?? null,
        d.phone ?? null,
        d.email ?? null,
        d.paymentTermDays,
        d.leadTimeDays,
        d.notes ?? null,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid));
  }

  update(id: number, input: z.input<typeof updateSupplierSchema>): Supplier {
    const d = updateSupplierSchema.parse(input);
    const c = this.get(id);
    if (d.name && d.name !== c.name) this.ensureUniqueName(d.name);
    this.db
      .prepare(
        `UPDATE suppliers SET name = ?, document = ?, contact_name = ?, phone = ?, email = ?, payment_term_days = ?,
           lead_time_days = ?, notes = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        d.name ?? c.name,
        d.document ?? c.document,
        d.contactName ?? c.contactName,
        d.phone ?? c.phone,
        d.email ?? c.email,
        d.paymentTermDays ?? c.paymentTermDays,
        d.leadTimeDays ?? c.leadTimeDays,
        d.notes ?? c.notes,
        (d.active ?? c.active) ? 1 : 0,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /** Último preço pago a este fornecedor por insumo (por unidade de estoque). */
  prices(id: number): SupplierPrice[] {
    this.get(id);
    const rows = this.db
      .prepare(
        `SELECT i.id AS ingredient_id, i.name, i.unit, po.id AS po_id, po.received_at,
                it.received_price_cents, it.factor
         FROM purchase_order_items it
         JOIN purchase_orders po ON po.id = it.purchase_order_id
         JOIN ingredients i ON i.id = it.ingredient_id
         WHERE po.supplier_id = ? AND po.status = 'recebido' AND it.received_quantity > 0
         ORDER BY po.received_at DESC, it.id DESC`,
      )
      .all(id) as Row[];
    const seen = new Set<number>();
    const out: SupplierPrice[] = [];
    for (const r of rows) {
      if (seen.has(r.ingredient_id)) continue;
      seen.add(r.ingredient_id);
      out.push({
        ingredientId: r.ingredient_id,
        ingredientName: r.name,
        unit: r.unit,
        unitPriceCents: Math.round(r.received_price_cents / r.factor),
        purchaseOrderId: r.po_id,
        receivedAt: r.received_at,
      });
    }
    return out.sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
  }

  private ensureUniqueName(name: string): void {
    if (this.db.prepare("SELECT 1 FROM suppliers WHERE name = ?").get(name)) {
      throw new AppError(`Já existe um fornecedor chamado "${name}"`, 409);
    }
  }
}
