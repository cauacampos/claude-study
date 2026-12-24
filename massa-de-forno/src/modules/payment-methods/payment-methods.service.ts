import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuthUser } from "../../shared/auth.js";

export const createPaymentMethodSchema = z.object({
  /** Identificador usado nos pagamentos (ex.: "vale_refeicao"). Não muda depois de criado. */
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,29}$/, "Use letras minúsculas, números e _ (ex.: vale_refeicao)"),
  name: z.string().trim().min(1),
  feePercent: z.number().min(0).max(99.99).default(0),
  /** Dias até o dinheiro cair na conta. null = a data é informada em cada pagamento. */
  settlementDays: z.number().int().nonnegative().nullable().default(0),
  isCash: z.boolean().default(false),
  requiresCustomer: z.boolean().default(false),
  position: z.number().int().default(0),
});

export const updatePaymentMethodSchema = createPaymentMethodSchema
  .omit({ code: true })
  .partial()
  .extend({ active: z.boolean().optional() });

export interface PaymentMethod {
  code: string;
  name: string;
  /** Taxa cobrada (maquininha, app de vale): descontada do valor recebido. */
  feePercent: number;
  settlementDays: number | null;
  isCash: boolean;
  requiresCustomer: boolean;
  active: boolean;
  position: number;
}

type Row = Record<string, any>;

function toMethod(r: Row): PaymentMethod {
  return {
    code: r.code,
    name: r.name,
    feePercent: r.fee_percent,
    settlementDays: r.settlement_days,
    isCash: r.is_cash === 1,
    requiresCustomer: r.requires_customer === 1,
    active: r.active === 1,
    position: r.position,
  };
}

/**
 * Formas de pagamento aceitas. As padrão (dinheiro, pix, débito, crédito,
 * fiado, outros) são criadas junto com o banco; taxas e prazos são editáveis.
 */
export class PaymentMethodsService {
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    opts: { audit?: AuditService } = {},
  ) {
    this.audit = opts.audit ?? new AuditService(db);
  }

  list(filters: { includeInactive?: boolean } = {}): PaymentMethod[] {
    const where = filters.includeInactive ? "" : "WHERE active = 1";
    return (this.db.prepare(`SELECT * FROM payment_methods ${where} ORDER BY position, name`).all() as Row[]).map(toMethod);
  }

  get(code: string): PaymentMethod {
    const row = this.db.prepare("SELECT * FROM payment_methods WHERE code = ?").get(code) as Row | undefined;
    if (!row) throw new NotFoundError("Forma de pagamento", code);
    return toMethod(row);
  }

  /** Forma de pagamento que pode ser usada agora (existe e está ativa). */
  usable(code: string): PaymentMethod {
    const row = this.db.prepare("SELECT * FROM payment_methods WHERE code = ?").get(code) as Row | undefined;
    if (!row) throw new AppError(`Forma de pagamento "${code}" não existe`);
    const m = toMethod(row);
    if (!m.active) throw new ConflictError(`Forma de pagamento "${m.name}" está desativada`);
    return m;
  }

  /** Taxa em centavos sobre um valor. */
  feeFor(method: PaymentMethod, amountCents: number): number {
    return Math.round((amountCents * method.feePercent) / 100);
  }

  create(input: z.input<typeof createPaymentMethodSchema>): PaymentMethod {
    const d = createPaymentMethodSchema.parse(input);
    if (this.db.prepare("SELECT 1 FROM payment_methods WHERE code = ?").get(d.code)) {
      throw new ConflictError(`Já existe a forma de pagamento "${d.code}"`);
    }
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO payment_methods (code, name, fee_percent, settlement_days, is_cash, requires_customer, position,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.code,
        d.name,
        d.feePercent,
        d.settlementDays,
        d.isCash ? 1 : 0,
        d.requiresCustomer ? 1 : 0,
        d.position,
        now,
        now,
      );
    return this.get(d.code);
  }

  /**
   * Mudar taxa/prazo vale para os próximos pagamentos; os já registrados não mudam. Mudança de
   * taxa, prazo ou "exige cliente" entra na trilha (antes e depois). Não deixa de exigir cliente
   * enquanto houver conta em aberto na forma (o nome é de quem deve).
   */
  update(code: string, input: z.input<typeof updatePaymentMethodSchema>, actor?: AuthUser): PaymentMethod {
    const d = updatePaymentMethodSchema.parse(input);
    const c = this.get(code);
    return transaction(this.db, () => {
      // Deixar de exigir cliente com conta em aberto: a retenção passaria a apagar o nome de quem deve.
      if (c.requiresCustomer && d.requiresCustomer === false) {
        const open = this.db
          .prepare("SELECT 1 FROM receivables WHERE payment_method = ? AND status = 'pendente' LIMIT 1")
          .get(code);
        if (open) throw new ConflictError("Há contas em aberto nesta forma: receba ou cancele antes de deixar de exigir o cliente");
      }
      this.db
        .prepare(
          `UPDATE payment_methods SET name = ?, fee_percent = ?, settlement_days = ?, is_cash = ?, requires_customer = ?,
             position = ?, active = ?, updated_at = ?
           WHERE code = ?`,
        )
        .run(
          d.name ?? c.name,
          d.feePercent ?? c.feePercent,
          d.settlementDays === undefined ? c.settlementDays : d.settlementDays,
          (d.isCash ?? c.isCash) ? 1 : 0,
          (d.requiresCustomer ?? c.requiresCustomer) ? 1 : 0,
          d.position ?? c.position,
          (d.active ?? c.active) ? 1 : 0,
          nowIso(),
          code,
        );
      const after = this.get(code);
      if (
        after.feePercent !== c.feePercent ||
        after.settlementDays !== c.settlementDays ||
        after.requiresCustomer !== c.requiresCustomer
      ) {
        this.audit.record({
          userId: actor?.id,
          action: "pagamento.forma",
          entity: "forma_pagamento",
          details: {
            code,
            feeFrom: c.feePercent,
            feeTo: after.feePercent,
            daysFrom: c.settlementDays,
            daysTo: after.settlementDays,
            ...(after.requiresCustomer !== c.requiresCustomer
              ? { requiresCustomer: { from: c.requiresCustomer, to: after.requiresCustomer } }
              : {}),
          },
        });
      }
      return after;
    });
  }
}
