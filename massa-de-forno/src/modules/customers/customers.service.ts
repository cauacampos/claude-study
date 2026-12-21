import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { dateOnly } from "../../shared/validation.js";

/** Telefone guardado só com dígitos, para buscar "(11) 99999-0000" e "11999990000" igual. */
export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, "");
}

const phoneSchema = z
  .string()
  .trim()
  .transform(normalizePhone)
  .refine((p) => p.length >= 10 && p.length <= 13, "Telefone deve ter DDD + número (10 a 13 dígitos)");

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1),
  phone: phoneSchema.optional(),
  email: z.email().optional(),
  address: z.string().trim().optional(),
  addressNotes: z.string().trim().optional(),
  birthDate: dateOnly.optional(),
  notes: z.string().trim().optional(),
});

export const updateCustomerSchema = z.object({
  name: z.string().trim().min(1).optional(),
  phone: phoneSchema.nullable().optional(),
  email: z.email().nullable().optional(),
  address: z.string().trim().nullable().optional(),
  addressNotes: z.string().trim().nullable().optional(),
  birthDate: dateOnly.nullable().optional(),
  notes: z.string().trim().nullable().optional(),
  active: z.boolean().optional(),
});

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  addressNotes: string | null;
  birthDate: string | null;
  notes: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerHistory {
  /** Vendas pagas ligadas ao cliente: pedidos de balcão/delivery e contas de mesa. */
  purchases: number;
  totalSpentCents: number;
  averageTicketCents: number;
  lastPurchaseAt: string | null;
  /** Fiado em aberto. */
  openTabCents: number;
}

type Row = Record<string, any>;

export class CustomersService {
  constructor(private readonly db: Database) {}

  /** Busca por nome ou telefone: GET /customers?q=ana ou ?q=99999 */
  list(filters: { q?: string; includeInactive?: boolean } = {}): Customer[] {
    const where: string[] = [];
    const params: string[] = [];
    if (!filters.includeInactive) where.push("active = 1");
    if (filters.q?.trim()) {
      const digits = normalizePhone(filters.q);
      where.push(digits ? "(name LIKE ? OR phone LIKE ?)" : "name LIKE ?");
      params.push(`%${filters.q.trim()}%`);
      if (digits) params.push(`%${digits}%`);
    }
    return (
      this.db
        .prepare(`SELECT * FROM customers ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY name`)
        .all(...params) as Row[]
    ).map(toCustomer);
  }

  get(id: number): Customer {
    const row = this.db.prepare("SELECT * FROM customers WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Cliente", id);
    return toCustomer(row);
  }

  findByPhone(phone: string): Customer | null {
    const row = this.db.prepare("SELECT * FROM customers WHERE phone = ?").get(normalizePhone(phone)) as Row | undefined;
    return row ? toCustomer(row) : null;
  }

  create(input: z.input<typeof createCustomerSchema>): Customer {
    const d = createCustomerSchema.parse(input);
    if (d.phone) this.ensureUniquePhone(d.phone);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO customers (name, phone, email, address, address_notes, birth_date, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.name,
        d.phone ?? null,
        d.email ?? null,
        d.address ?? null,
        d.addressNotes ?? null,
        d.birthDate ?? null,
        d.notes ?? null,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid));
  }

  update(id: number, input: z.input<typeof updateCustomerSchema>): Customer {
    const d = updateCustomerSchema.parse(input);
    const c = this.get(id);
    if (d.phone && d.phone !== c.phone) this.ensureUniquePhone(d.phone);
    const pick = <T>(value: T | undefined, current: T) => (value === undefined ? current : value);
    this.db
      .prepare(
        `UPDATE customers SET name = ?, phone = ?, email = ?, address = ?, address_notes = ?, birth_date = ?, notes = ?,
                              active = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        d.name ?? c.name,
        pick(d.phone, c.phone),
        pick(d.email, c.email),
        pick(d.address, c.address),
        pick(d.addressNotes, c.addressNotes),
        pick(d.birthDate, c.birthDate),
        pick(d.notes, c.notes),
        (d.active ?? c.active) ? 1 : 0,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /** Resumo do cliente: quantas vezes comprou, quanto gastou, fiado em aberto. */
  history(id: number): CustomerHistory {
    this.get(id);
    const sales = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total, MAX(closed_at) AS last FROM (
           SELECT o.id, o.closed_at, (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables r
                                      WHERE r.order_id = o.id AND r.status != 'cancelada') AS total
           FROM orders o WHERE o.customer_id = ? AND o.status = 'fechado' AND o.type != 'mesa'
           UNION ALL
           SELECT b.id, b.closed_at, (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables r
                                      WHERE r.bill_id = b.id AND r.status != 'cancelada') AS total
           FROM table_bills b WHERE b.customer_id = ? AND b.status = 'paga'
         )`,
      )
      .get(id, id) as Row;
    const fiado = this.db
      .prepare(
        "SELECT COALESCE(SUM(amount_cents), 0) AS v FROM receivables WHERE customer_id = ? AND status = 'pendente' AND payment_method = 'fiado'",
      )
      .get(id) as Row;
    return {
      purchases: sales.n,
      totalSpentCents: sales.total,
      averageTicketCents: sales.n ? Math.round(sales.total / sales.n) : 0,
      lastPurchaseAt: sales.last,
      openTabCents: fiado.v,
    };
  }

  private ensureUniquePhone(phone: string): void {
    const other = this.findByPhone(phone);
    if (other) throw new AppError(`Telefone já cadastrado para "${other.name}" (cliente ${other.id})`, 409);
  }
}

function toCustomer(r: Row): Customer {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    addressNotes: r.address_notes,
    birthDate: r.birth_date,
    notes: r.notes,
    active: r.active === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
