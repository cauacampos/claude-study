import { randomBytes } from "node:crypto";
import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuthUser } from "../../shared/auth.js";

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
 * Status que podem ser definidos manualmente. "ocupada" é controlado pela
 * conta da mesa: a mesa fica ocupada quando a conta abre e só volta a ficar
 * livre quando a conta é paga (ou cancelada).
 */
export const setStatusSchema = z.object({
  status: z.enum(["livre", "reservada", "inativa"]),
});

export interface RestaurantTable {
  id: number;
  number: number;
  seats: number;
  status: TableStatus;
  /** Conta aberta na mesa (null se a mesa não está em atendimento). Mesa juntada aponta para a conta da mesa principal. */
  openBillId: number | null;
  createdAt: string;
  updatedAt: string;
}

/** QR code da mesa (só dono/gerente veem: quem tem o código pede na mesa). */
export interface TableQrCode {
  tableId: number;
  number: number;
  status: TableStatus;
  qrToken: string;
}

type Row = Record<string, any>;

/** Código aleatório do QR code (16 caracteres, seguro para URL; impossível de adivinhar). */
const newQrToken = () => randomBytes(12).toString("base64url");

export class TablesService {
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    opts: { audit?: AuditService } = {},
  ) {
    this.audit = opts.audit ?? new AuditService(db);
  }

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
      .prepare("INSERT INTO tables (number, seats, qr_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(data.number, data.seats, newQrToken(), now, now);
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
    if (table.openBillId) {
      throw new ConflictError(
        `Mesa ${table.number} tem a conta #${table.openBillId} em aberto; ela só é liberada quando a conta for paga`,
      );
    }
    this.writeStatus(id, status);
    return this.get(id);
  }

  /** Códigos dos QR codes de todas as mesas (para imprimir). */
  listQrCodes(): TableQrCode[] {
    const rows = this.db.prepare("SELECT id, number, status, qr_token FROM tables ORDER BY number").all() as Row[];
    return rows.map((r) => ({ tableId: r.id, number: r.number, status: r.status, qrToken: r.qr_token }));
  }

  /** Troca o código da mesa (ex.: foto do QR vazou): o QR antigo para de funcionar. */
  /** Entra na trilha (quem trocou e quando; o código não vai para a trilha). */
  regenerateQrCode(id: number, actor?: AuthUser): TableQrCode {
    const table = this.get(id);
    return transaction(this.db, () => {
      this.db.prepare("UPDATE tables SET qr_token = ?, updated_at = ? WHERE id = ?").run(newQrToken(), nowIso(), id);
      this.audit.record({ userId: actor?.id, action: "mesa.qr", entity: "mesa", entityId: id, details: { number: table.number } });
      return this.listQrCodes().find((q) => q.tableId === id)!;
    });
  }

  /** Mesa do QR code; código desconhecido ou mesa inativa = "QR code inválido". */
  getByQrToken(token: string): RestaurantTable {
    const row = this.db.prepare("SELECT id FROM tables WHERE qr_token = ?").get(token) as Row | undefined;
    const table = row ? this.get(row.id) : null;
    if (!table || table.status === "inativa") throw new AppError("QR code inválido ou mesa fora de uso", 404);
    return table;
  }

  /** Uso interno (contas): marca a mesa como ocupada/livre. */
  writeStatus(id: number, status: TableStatus): void {
    this.db.prepare("UPDATE tables SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), id);
  }

  /**
   * Abre uma conta na mesa (clientes sentaram) e marca a mesa como ocupada.
   * Mesa reservada pode ser aberta: significa que o cliente da reserva chegou.
   */
  openBill(
    id: number,
    data: { customerId?: number; customerName?: string; notes?: string } = {},
    userId: number | null = null,
  ): number {
    const table = this.get(id);
    if (table.status === "inativa") throw new AppError(`Mesa ${table.number} está inativa`);
    if (table.openBillId) {
      throw new ConflictError(`Mesa ${table.number} já tem a conta #${table.openBillId} aberta`);
    }
    const { lastInsertRowid } = this.db
      .prepare(
        "INSERT INTO table_bills (table_id, customer_id, customer_name, notes, opened_by, opened_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, data.customerId ?? null, data.customerName ?? null, data.notes ?? null, userId, nowIso());
    this.writeStatus(id, "ocupada");
    return Number(lastInsertRowid);
  }

  /** Conta aberta da mesa; abre uma nova se ainda não houver (primeiro pedido). */
  ensureOpenBill(id: number, userId: number | null = null): number {
    return this.get(id).openBillId ?? this.openBill(id, {}, userId);
  }

  private baseSelect(): string {
    // A conta aberta da mesa: aquela em que ela é a mesa principal ou em que foi juntada.
    return `SELECT t.*, (
              SELECT b.id FROM table_bills b
              WHERE b.status = 'aberta' AND (
                b.table_id = t.id OR EXISTS (SELECT 1 FROM bill_tables bt WHERE bt.bill_id = b.id AND bt.table_id = t.id)
              )
              ORDER BY b.id DESC LIMIT 1
            ) AS open_bill_id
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
    openBillId: r.open_bill_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
