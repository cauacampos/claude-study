import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { cents, positiveCents } from "../../shared/validation.js";
import type { PaymentMethodsService } from "../payment-methods/payment-methods.service.js";
import type { AuditService } from "../audit/audit.service.js";

export const openCashSchema = z.object({
  /** Troco inicial na gaveta. */
  openingCents: cents,
  notes: z.string().trim().optional(),
});

export const cashMovementSchema = z.object({
  amountCents: positiveCents,
  description: z.string().trim().min(1, "Informe o motivo"),
});

export const closeCashSchema = z.object({
  /** Dinheiro contado na gaveta no fechamento. */
  countedCents: cents,
  notes: z.string().trim().optional(),
});

export type CashMovementType = "venda" | "recebimento" | "sangria" | "suprimento";

export interface CashMovement {
  id: number;
  type: CashMovementType;
  paymentMethod: string | null;
  amountCents: number;
  description: string | null;
  receivableId: number | null;
  userId: number | null;
  createdAt: string;
}

export interface CashSession {
  id: number;
  status: "aberto" | "fechado";
  openingCents: number;
  openedBy: number | null;
  openedAt: string;
  closedBy: number | null;
  closedAt: string | null;
  notes: string | null;
  totals: {
    /** Vendas e recebimentos por forma de pagamento (todas as formas, não só dinheiro). */
    byPaymentMethod: Record<string, number>;
    salesCents: number;
    receiptsCents: number;
    withdrawalsCents: number; // sangrias
    depositsCents: number; // suprimentos
    /** Dinheiro que deveria estar na gaveta: troco + entradas em dinheiro + suprimentos - sangrias. */
    expectedCashCents: number;
    countedCents: number | null;
    /** Contado - esperado (negativo = faltou dinheiro). */
    differenceCents: number | null;
  };
  movements: CashMovement[];
}

type Row = Record<string, any>;

function toMovement(r: Row): CashMovement {
  return {
    id: r.id,
    type: r.type,
    paymentMethod: r.payment_method,
    amountCents: r.amount_cents,
    description: r.description,
    receivableId: r.receivable_id,
    userId: r.user_id,
    createdAt: r.created_at,
  };
}

/**
 * Caixa: abertura com troco, sangrias (retiradas), suprimentos (reforço de
 * troco) e fechamento com conferência do dinheiro. Só existe um caixa aberto
 * por vez, e nenhum pagamento é registrado sem caixa aberto.
 */
export class CashService {
  constructor(
    private readonly db: Database,
    private readonly deps: { paymentMethods: PaymentMethodsService; audit: AuditService },
  ) {}

  list(): CashSession[] {
    return (this.db.prepare("SELECT id FROM cash_sessions ORDER BY id DESC").all() as Row[]).map((r) => this.get(r.id));
  }

  get(id: number): CashSession {
    const s = this.db.prepare("SELECT * FROM cash_sessions WHERE id = ?").get(id) as Row | undefined;
    if (!s) throw new NotFoundError("Caixa", id);
    const movements = (
      this.db.prepare("SELECT * FROM cash_movements WHERE session_id = ? ORDER BY id").all(id) as Row[]
    ).map(toMovement);
    const cashCodes = new Set(this.deps.paymentMethods.list({ includeInactive: true }).filter((m) => m.isCash).map((m) => m.code));

    const byPaymentMethod: Record<string, number> = {};
    let sales = 0;
    let receipts = 0;
    let withdrawals = 0;
    let deposits = 0;
    let cashIn = 0;
    for (const m of movements) {
      if (m.type === "venda" || m.type === "recebimento") {
        byPaymentMethod[m.paymentMethod!] = (byPaymentMethod[m.paymentMethod!] ?? 0) + m.amountCents;
        if (m.type === "venda") sales += m.amountCents;
        else receipts += m.amountCents;
        if (cashCodes.has(m.paymentMethod!)) cashIn += m.amountCents;
      } else if (m.type === "sangria") withdrawals += m.amountCents;
      else deposits += m.amountCents;
    }
    const expected = s.opening_cents + cashIn + deposits - withdrawals;
    return {
      id: s.id,
      status: s.status,
      openingCents: s.opening_cents,
      openedBy: s.opened_by,
      openedAt: s.opened_at,
      closedBy: s.closed_by,
      closedAt: s.closed_at,
      notes: s.notes,
      totals: {
        byPaymentMethod,
        salesCents: sales,
        receiptsCents: receipts,
        withdrawalsCents: withdrawals,
        depositsCents: deposits,
        // depois de fechado, vale o que foi gravado no fechamento
        expectedCashCents: s.status === "fechado" ? s.expected_cents : expected,
        countedCents: s.counted_cents,
        differenceCents: s.difference_cents,
      },
      movements,
    };
  }

  /** Caixa aberto agora, ou null. */
  current(): CashSession | null {
    const row = this.db.prepare("SELECT id FROM cash_sessions WHERE status = 'aberto'").get() as Row | undefined;
    return row ? this.get(row.id) : null;
  }

  open(input: z.input<typeof openCashSchema>, userId: number | null = null): CashSession {
    const d = openCashSchema.parse(input);
    return transaction(this.db, () => {
      if (this.current()) throw new ConflictError("Já existe um caixa aberto; feche-o antes de abrir outro");
      const { lastInsertRowid } = this.db
        .prepare("INSERT INTO cash_sessions (opening_cents, notes, opened_by, opened_at) VALUES (?, ?, ?, ?)")
        .run(d.openingCents, d.notes ?? null, userId, nowIso());
      const id = Number(lastInsertRowid);
      this.deps.audit.record({ userId, action: "caixa.abrir", entity: "caixa", entityId: id, details: { openingCents: d.openingCents } });
      return this.get(id);
    });
  }

  /** Sangria: retirada de dinheiro da gaveta (ex.: levar ao cofre, pagar um entregador). */
  withdraw(input: z.input<typeof cashMovementSchema>, userId: number | null = null): CashSession {
    const d = cashMovementSchema.parse(input);
    return transaction(this.db, () => {
      const session = this.requireOpen();
      if (d.amountCents > session.totals.expectedCashCents) {
        throw new AppError(`Sangria maior que o dinheiro na gaveta (${session.totals.expectedCashCents} centavos)`);
      }
      this.insert(session.id, "sangria", null, d.amountCents, d.description, null, userId);
      return this.get(session.id);
    });
  }

  /** Suprimento: dinheiro colocado na gaveta (ex.: reforço de troco). */
  deposit(input: z.input<typeof cashMovementSchema>, userId: number | null = null): CashSession {
    const d = cashMovementSchema.parse(input);
    const session = this.requireOpen();
    this.insert(session.id, "suprimento", null, d.amountCents, d.description, null, userId);
    return this.get(session.id);
  }

  /** Fecha o caixa conferindo o dinheiro contado com o esperado. */
  close(input: z.input<typeof closeCashSchema>, userId: number | null = null): CashSession {
    const d = closeCashSchema.parse(input);
    return transaction(this.db, () => {
      const session = this.requireOpen();
      const expected = session.totals.expectedCashCents;
      const notes = [session.notes, d.notes].filter(Boolean).join(" | ") || null;
      this.db
        .prepare(
          `UPDATE cash_sessions SET status = 'fechado', expected_cents = ?, counted_cents = ?, difference_cents = ?,
             notes = ?, closed_by = ?, closed_at = ?
           WHERE id = ?`,
        )
        .run(expected, d.countedCents, d.countedCents - expected, notes, userId, nowIso(), session.id);
      this.deps.audit.record({
        userId,
        action: "caixa.fechar",
        entity: "caixa",
        entityId: session.id,
        details: { expectedCents: expected, countedCents: d.countedCents, differenceCents: d.countedCents - expected },
      });
      return this.get(session.id);
    });
  }

  /**
   * Registra uma entrada no caixa aberto (usado pelas contas a receber).
   * Devolve o id do caixa. Sem caixa aberto, o pagamento é recusado.
   */
  registerEntry(params: {
    type: "venda" | "recebimento";
    paymentMethod: string;
    amountCents: number;
    description: string;
    receivableId: number;
  }): number {
    const session = this.requireOpen();
    this.insert(session.id, params.type, params.paymentMethod, params.amountCents, params.description, params.receivableId, null);
    return session.id;
  }

  requireOpen(): CashSession {
    const session = this.current();
    if (!session) throw new ConflictError("O caixa está fechado: abra o caixa antes de registrar pagamentos");
    return session;
  }

  private insert(
    sessionId: number,
    type: CashMovementType,
    method: string | null,
    amountCents: number,
    description: string | null,
    receivableId: number | null,
    userId: number | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO cash_movements (session_id, type, payment_method, amount_cents, description, receivable_id, user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(sessionId, type, method, amountCents, description, receivableId, userId, nowIso());
  }
}
