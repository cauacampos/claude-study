import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";

export const TABLE_STATUSES = ["livre", "ocupada", "reservada", "inativa"] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];

export const createTableSchema = z.object({
  number: z.number().int().positive(),
  seats: z.number().int().positive(),
});

export const updateTableSchema = z.object({
  number: z.number().int().positive().optional(),
  seats: z.number().int().positive().optional(),
});

/**
 * Status que podem ser definidos manualmente. "ocupada" é controlado pelos
 * pedidos: a mesa fica ocupada ao abrir um pedido e livre ao fechá-lo.
 */
export const setStatusSchema = z.object({
  status: z.enum(["livre", "reservada", "inativa"]),
});

export interface RestaurantTable {
  id: number;
  number: number;
  seats: number;
  status: TableStatus;
  openOrderId: number | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

export class TablesService {
  constructor(private readonly db: Database) {}

  list(filters: { status?: TableStatus } = {}): RestaurantTable[] {
    const rows = filters.status
      ? this.db.prepare(`${this.baseSelect()} WHERE t.status = ? ORDER BY t.number`).all(filters.status)
      : this.db.prepare(`${this.baseSelect()} ORDER BY t.number`).all();
    return (rows as Row[]).map(toTable);
  }

  get(id: number): RestaurantTable {
    const row = this.db.prepare(`${this.baseSelect()} WHERE t.id = ?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Mesa", id);
    return toTable(row);
  }

  create(input: z.input<typeof createTableSchema>): RestaurantTable {
    const data = createTableSchema.parse(input);
    this.ensureUniqueNumber(data.number);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO tables (number, seats, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(data.number, data.seats, now, now);
    return this.get(Number(lastInsertRowid));
  }

  update(id: number, input: z.input<typeof updateTableSchema>): RestaurantTable {
    const data = updateTableSchema.parse(input);
    const current = this.get(id);
    if (data.number && data.number !== current.number) this.ensureUniqueNumber(data.number);
    this.db
      .prepare("UPDATE tables SET number = ?, seats = ?, updated_at = ? WHERE id = ?")
      .run(data.number ?? current.number, data.seats ?? current.seats, nowIso(), id);
    return this.get(id);
  }

  setStatus(id: number, input: z.input<typeof setStatusSchema>): RestaurantTable {
    const { status } = setStatusSchema.parse(input);
    const table = this.get(id);
    if (table.openOrderId) {
      throw new ConflictError(
        `Mesa ${table.number} tem o pedido #${table.openOrderId} em aberto; feche ou cancele o pedido antes`,
      );
    }
    this.writeStatus(id, status);
    return this.get(id);
  }

  /** Uso interno (pedidos): marca a mesa como ocupada/livre. */
  writeStatus(id: number, status: TableStatus): void {
    this.db.prepare("UPDATE tables SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), id);
  }

  /** Garante que a mesa pode receber um novo pedido. */
  assertAvailableForOrder(id: number): RestaurantTable {
    const table = this.get(id);
    if (table.status === "inativa") throw new AppError(`Mesa ${table.number} está inativa`);
    if (table.openOrderId) {
      throw new ConflictError(`Mesa ${table.number} já tem o pedido #${table.openOrderId} em aberto`);
    }
    return table;
  }

  private baseSelect(): string {
    return `SELECT t.*, (
              SELECT o.id FROM orders o
              WHERE o.table_id = t.id AND o.status NOT IN ('fechado','cancelado')
              ORDER BY o.id DESC LIMIT 1
            ) AS open_order_id
            FROM tables t`;
  }

  private ensureUniqueNumber(number: number): void {
    const exists = this.db.prepare("SELECT 1 FROM tables WHERE number = ?").get(number);
    if (exists) throw new AppError(`Já existe a mesa ${number}`, 409);
  }
}

function toTable(r: Row): RestaurantTable {
  return {
    id: r.id,
    number: r.number,
    seats: r.seats,
    status: r.status,
    openOrderId: r.open_order_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
