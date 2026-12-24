import { randomBytes } from "node:crypto";
import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import type { AuthUser } from "../../shared/auth.js";
import { nowIso, today } from "../../shared/dates.js";
import { cents, dateOnly, positiveCents } from "../../shared/validation.js";
import type { AuditService } from "../audit/audit.service.js";
import type { ProductsService } from "../products/products.service.js";
import { CUSTOMER_LIMITS, normalizePhone } from "../customers/customers.service.js";
import {
  MAX_CUSTOMER_ORDER_UNITS,
  NOT_ACCEPTED_SQL,
  couponDiscountCents,
  customerOrderSchema,
  toCustomerView,
  type CustomerOrderStatus,
  type CustomerOrderView,
  type Order,
  type OrdersService,
} from "../orders/orders.service.js";

/** Pedidos online esperando a equipe aceitar, no total (contra enxurrada de pedidos falsos). */
export const MAX_WAITING_ONLINE_ORDERS = 30;
/** Pedido do site que ninguém aceitou nesse tempo é recusado sozinho (2 h). */
export const ONLINE_AUTO_REJECT_MS = 2 * 60 * 60 * 1000;
/** De quanto em quanto tempo o servidor confere os pedidos parados. */
export const ONLINE_AUTO_REJECT_CHECK_MS = 5 * 60 * 1000;
export const AUTO_REJECT_REASON = "Recusado automaticamente: a loja não confirmou em 2 horas";
/** Pedidos esperando a equipe com o mesmo telefone. */
export const MAX_WAITING_PER_PHONE = 2;
/** Gorjeta: até este valor (R$ 200,00). */
export const MAX_TIP_CENTS = 20_000;
export const PAYMENT_PREFERENCES = ["pix", "dinheiro", "cartao"] as const;

export interface OnlineSettings {
  /** Pedido online aberto agora (a gestão pausa quando quiser). */
  active: boolean;
  deliveryEnabled: boolean;
  pickupEnabled: boolean;
  deliveryFeeCents: number;
  /** Mínimo dos itens (sem taxa, desconto ou gorjeta). */
  minOrderCents: number;
}

export const settingsSchema = z.object({
  active: z.boolean().optional(),
  deliveryEnabled: z.boolean().optional(),
  pickupEnabled: z.boolean().optional(),
  deliveryFeeCents: cents.max(100_000).optional(),
  minOrderCents: cents.max(1_000_000).optional(),
});

export const COUPON_CODE = /^[A-Za-z0-9_-]{3,30}$/;

export const couponSchema = z
  .object({
    code: z.string().trim().regex(COUPON_CODE, "Código do cupom: 3 a 30 letras, números, - ou _"),
    kind: z.enum(["percent", "fixed"]),
    value: positiveCents,
    minOrderCents: cents.default(0),
    validUntil: dateOnly.nullable().optional(),
    maxUses: z.number().int().positive().nullable().optional(),
    active: z.boolean().default(true),
  })
  .refine((c) => c.kind !== "percent" || c.value <= 100, { path: ["value"], message: "Desconto em % vai de 1 a 100" });

export interface Coupon {
  id: number;
  code: string;
  kind: "percent" | "fixed";
  /** % (1 a 100) ou centavos. */
  value: number;
  minOrderCents: number;
  validUntil: string | null;
  maxUses: number | null;
  /** Pedidos não cancelados com o cupom. */
  uses: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

const items = customerOrderSchema.shape.items;
const couponCode = z.string().trim().max(30).optional();
const tip = cents.max(MAX_TIP_CENTS, "Gorjeta de até R$ 200,00").default(0);

/** Orçamento no carrinho: taxa, desconto do cupom, gorjeta e total (nada é gravado). */
export const quoteSchema = z.object({
  type: z.enum(["delivery", "retirada"]),
  items,
  couponCode,
  tipCents: tip,
});

/**
 * Pedido do cliente pelo cardápio, sem conta nem cadastro. Só o necessário: nome e telefone
 * (para a equipe falar com ele) e, no delivery, o endereço.
 */
export const onlineOrderSchema = z
  .object({
    type: z.enum(["delivery", "retirada"]),
    customerName: z.string().trim().min(2, "Informe seu nome").max(60),
    customerPhone: z
      .string()
      .trim()
      .max(CUSTOMER_LIMITS.phone)
      .transform(normalizePhone)
      .refine((p) => p.length >= 10 && p.length <= 13, "Informe um telefone com DDD"),
    address: z.string().trim().max(CUSTOMER_LIMITS.address).optional(),
    addressNotes: z.string().trim().max(CUSTOMER_LIMITS.addressNotes).optional(),
    notes: z.string().trim().max(200).optional(),
    items,
    couponCode,
    tipCents: tip,
    paymentPreference: z.enum(PAYMENT_PREFERENCES, { error: "Escolha como vai pagar" }),
    changeForCents: positiveCents.max(1_000_000).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.type === "delivery" && (!d.address || d.address.length < 5)) {
      ctx.addIssue({ code: "custom", path: ["address"], message: "Informe o endereço de entrega" });
    }
    if (d.changeForCents !== undefined && d.paymentPreference !== "dinheiro") {
      ctx.addIssue({ code: "custom", path: ["changeForCents"], message: "Troco só no pagamento em dinheiro" });
    }
  });

/** Resumo do valor do pedido online. */
export interface OnlineQuote {
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  tipCents: number;
  totalCents: number;
  minOrderCents: number;
  /** Cupom aplicado (código como cadastrado) e o que ele dá. */
  coupon: { code: string; label: string } | null;
}

/** O que o cliente vê ao acompanhar (sem nome, telefone ou endereço). */
export interface OnlineOrderView extends CustomerOrderView {
  type: "delivery" | "retirada";
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  tipCents: number;
  paymentPreference: (typeof PAYMENT_PREFERENCES)[number] | null;
  changeForCents: number | null;
}

type Row = Record<string, any>;

/** Erro de cupom (conta para o limite de tentativas por aparelho). */
export class CouponError extends AppError {}

/**
 * Pedido online pelo cardápio aberto (delivery ou retirada), sem login. O pedido entra como
 * "cliente" (igual ao do QR da mesa): espera a equipe aceitar (`send`) ou recusar; o estoque só
 * baixa ao aceitar. Paga na entrega/retirada (o cliente só diz como prefere pagar).
 */
export class OnlineOrdersService {
  constructor(
    private readonly db: Database,
    private readonly deps: { orders: OrdersService; products: ProductsService; audit: AuditService },
  ) {}

  settings(): OnlineSettings {
    const r = this.db.prepare("SELECT * FROM online_order_settings WHERE id = 1").get() as Row;
    return {
      active: !!r.active,
      deliveryEnabled: !!r.delivery_enabled,
      pickupEnabled: !!r.pickup_enabled,
      deliveryFeeCents: r.delivery_fee_cents,
      minOrderCents: r.min_order_cents,
    };
  }

  updateSettings(input: z.input<typeof settingsSchema>, actor: AuthUser): OnlineSettings {
    const d = settingsSchema.parse(input);
    return transaction(this.db, () => {
      const before = this.settings();
      const next = { ...before, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) } as OnlineSettings;
      this.db
        .prepare(
          `UPDATE online_order_settings SET active = ?, delivery_enabled = ?, pickup_enabled = ?, delivery_fee_cents = ?,
             min_order_cents = ?, updated_at = ? WHERE id = 1`,
        )
        .run(+next.active, +next.deliveryEnabled, +next.pickupEnabled, next.deliveryFeeCents, next.minOrderCents, nowIso());
      const changes = Object.fromEntries(
        (Object.keys(next) as (keyof OnlineSettings)[])
          .filter((k) => next[k] !== before[k])
          .map((k) => [k, { from: before[k], to: next[k] }]),
      );
      if (Object.keys(changes).length) {
        this.deps.audit.record({ userId: actor.id, action: "pedido_online.config", entity: "configuracao", details: changes });
      }
      return this.settings();
    });
  }

  // --- cupons -----------------------------------------------------------------

  listCoupons(): Coupon[] {
    return (this.db.prepare(`${COUPON_SELECT} ORDER BY c.active DESC, c.code`).all() as Row[]).map(toCoupon);
  }

  getCoupon(id: number): Coupon {
    const row = this.db.prepare(`${COUPON_SELECT} WHERE c.id = ?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Cupom", id);
    return toCoupon(row);
  }

  saveCoupon(id: number | null, input: z.input<typeof couponSchema>, actor: AuthUser): Coupon {
    const d = couponSchema.parse(input);
    return transaction(this.db, () => {
      const clash = this.db.prepare("SELECT id FROM coupons WHERE code = ? COLLATE NOCASE").get(d.code) as Row | undefined;
      if (clash && clash.id !== id) throw new ConflictError(`Já existe o cupom ${d.code.toUpperCase()}`);
      const now = nowIso();
      const values = [d.code.toUpperCase(), d.kind, d.value, d.minOrderCents, d.validUntil ?? null, d.maxUses ?? null, +d.active];
      let couponId = id;
      const before = id === null ? null : this.getCoupon(id);
      if (id === null) {
        const { lastInsertRowid } = this.db
          .prepare(
            `INSERT INTO coupons (code, kind, value, min_order_cents, valid_until, max_uses, active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...values, now, now);
        couponId = Number(lastInsertRowid);
      } else {
        this.db
          .prepare(
            `UPDATE coupons SET code = ?, kind = ?, value = ?, min_order_cents = ?, valid_until = ?, max_uses = ?, active = ?,
               updated_at = ? WHERE id = ?`,
          )
          .run(...values, now, id);
      }
      this.deps.audit.record({
        userId: actor.id,
        action: "cupom.salvar",
        entity: "cupom",
        entityId: couponId!,
        details: this.couponAuditDetails(before, {
          code: values[0] as string,
          kind: d.kind,
          value: d.value,
          minOrderCents: d.minOrderCents,
          validUntil: d.validUntil ?? null,
          maxUses: d.maxUses ?? null,
          active: d.active,
        }),
      });
      return this.getCoupon(couponId!);
    });
  }

  /** Trilha do cupom: criado (todos os campos) ou editado (só o que mudou, de → para). */
  private couponAuditDetails(
    before: Coupon | null,
    after: Pick<Coupon, "code" | "kind" | "value" | "minOrderCents" | "validUntil" | "maxUses" | "active">,
  ): Record<string, unknown> {
    if (!before) return { ...after, created: true };
    const changes: Record<string, unknown> = { code: after.code };
    for (const key of Object.keys(after) as (keyof typeof after)[]) {
      if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
    }
    return changes;
  }

  /**
   * Cupom valendo para este subtotal (dos itens). Inexistente, inativo, vencido ou esgotado dá a
   * mesma mensagem (não ajuda a adivinhar códigos).
   */
  private applyCoupon(code: string, subtotalCents: number): { coupon: Coupon; discountCents: number } {
    const row = COUPON_CODE.test(code)
      ? (this.db.prepare(`${COUPON_SELECT} WHERE c.code = ? COLLATE NOCASE`).get(code) as Row | undefined)
      : undefined;
    const coupon = row ? toCoupon(row) : null;
    if (
      !coupon ||
      !coupon.active ||
      (coupon.validUntil !== null && coupon.validUntil < today()) ||
      (coupon.maxUses !== null && coupon.uses >= coupon.maxUses)
    ) {
      throw new CouponError("Cupom inválido ou expirado");
    }
    if (subtotalCents < coupon.minOrderCents) {
      // CouponError: conta no limite de tentativas (a mensagem revela que o código existe).
      throw new CouponError(`Este cupom vale para pedidos a partir de ${brl(coupon.minOrderCents)}`);
    }
    const discountCents = couponDiscountCents(coupon.kind, coupon.value, subtotalCents);
    return { coupon, discountCents };
  }

  // --- cliente ----------------------------------------------------------------

  /** O que o cardápio precisa saber para montar a finalização. */
  publicInfo(): OnlineSettings {
    return this.settings();
  }

  quote(input: z.input<typeof quoteSchema>): OnlineQuote {
    const d = quoteSchema.parse(input);
    const s = this.assertOpen(d.type);
    const subtotalCents = this.subtotal(d.items);
    return this.summary(s, d.type, subtotalCents, d.couponCode, d.tipCents);
  }

  /** Cria o pedido online e devolve o código para o cliente acompanhar. */
  create(input: z.input<typeof onlineOrderSchema>): OnlineOrderView & { trackingCode: string } {
    const d = onlineOrderSchema.parse(input);
    const units = d.items.reduce((s, i) => s + i.quantity, 0);
    if (units > MAX_CUSTOMER_ORDER_UNITS) {
      throw new AppError(`Um pedido pode ter até ${MAX_CUSTOMER_ORDER_UNITS} itens; para pedidos maiores, ligue para a loja`);
    }
    return transaction(this.db, () => {
      const s = this.assertOpen(d.type);
      const waiting = this.waiting();
      if (waiting.total >= MAX_WAITING_ONLINE_ORDERS) {
        throw new AppError("Estamos com muitos pedidos para confirmar. Tente de novo em alguns minutos.", 429);
      }
      if ((waiting.byPhone.get(d.customerPhone) ?? 0) >= MAX_WAITING_PER_PHONE) {
        throw new AppError("Você já tem pedidos esperando a confirmação da loja. Aguarde um pouco.", 429);
      }
      const delivery = d.type === "delivery";
      const order = this.deps.orders.create(
        {
          type: delivery ? "delivery" : "balcao",
          customerName: d.customerName,
          customerPhone: d.customerPhone,
          deliveryAddress: delivery ? [d.address, d.addressNotes].filter(Boolean).join(" - ") : undefined,
          deliveryFeeCents: delivery ? s.deliveryFeeCents : undefined,
          notes: d.notes || undefined,
          items: d.items,
        },
        null,
        "cliente",
      );
      // Os valores valem pelo pedido gravado (preços e escolhas conferidos pelo OrdersService).
      const q = this.summary(s, d.type, order.totals.subtotalCents, d.couponCode, d.tipCents);
      if (d.changeForCents !== undefined && d.changeForCents < q.totalCents) {
        throw new AppError(`O troco precisa ser para um valor a partir de ${brl(q.totalCents)}`);
      }
      const trackingCode = randomBytes(18).toString("base64url");
      const c = q.coupon
        ? (this.db.prepare("SELECT id, kind, value, min_order_cents FROM coupons WHERE code = ?").get(q.coupon.code) as Row)
        : null;
      this.db
        .prepare(
          `UPDATE orders SET discount_cents = ?, coupon_id = ?, coupon_kind = ?, coupon_value = ?, coupon_min_cents = ?,
             tip_cents = ?, payment_preference = ?, change_for_cents = ?, tracking_code = ? WHERE id = ?`,
        )
        .run(
          q.discountCents,
          c?.id ?? null,
          c?.kind ?? null,
          c?.value ?? null,
          c?.min_order_cents ?? null,
          q.tipCents,
          d.paymentPreference,
          d.changeForCents ?? null,
          trackingCode,
          order.id,
        );
      return { ...toOnlineView(this.deps.orders.get(order.id)), trackingCode };
    });
  }

  /** Cliente acompanha pelo código secreto (sem nome, telefone nem endereço). */
  track(code: string): OnlineOrderView {
    const row = this.db.prepare("SELECT id FROM orders WHERE tracking_code = ?").get(code) as Row | undefined;
    if (!row) throw new AppError("Pedido não encontrado", 404);
    return toOnlineView(this.deps.orders.get(row.id));
  }

  private assertOpen(type: "delivery" | "retirada"): OnlineSettings {
    const s = this.settings();
    if (!s.active) throw new ConflictError("Os pedidos pelo site estão pausados agora. Tente mais tarde ou ligue para a loja.");
    if (type === "delivery" && !s.deliveryEnabled) throw new ConflictError("O delivery está pausado agora; dá para pedir para retirar.");
    if (type === "retirada" && !s.pickupEnabled) throw new ConflictError("A retirada está pausada agora; dá para pedir delivery.");
    return s;
  }

  private summary(
    s: OnlineSettings,
    type: "delivery" | "retirada",
    subtotalCents: number,
    code: string | undefined,
    tipCents: number,
  ): OnlineQuote {
    if (subtotalCents < s.minOrderCents) {
      throw new AppError(`O pedido mínimo é de ${brl(s.minOrderCents)} (sem a taxa de entrega)`);
    }
    const applied = code ? this.applyCoupon(code, subtotalCents) : null;
    const deliveryFeeCents = type === "delivery" ? s.deliveryFeeCents : 0;
    const discountCents = applied?.discountCents ?? 0;
    return {
      subtotalCents,
      deliveryFeeCents,
      discountCents,
      tipCents,
      totalCents: subtotalCents + deliveryFeeCents - discountCents + tipCents,
      minOrderCents: s.minOrderCents,
      coupon: applied
        ? {
            code: applied.coupon.code,
            label: applied.coupon.kind === "percent" ? `${applied.coupon.value}% de desconto` : `${brl(applied.coupon.value)} de desconto`,
          }
        : null,
    };
  }

  /** Subtotal dos itens pelo cardápio (preço + adicionais das escolhas do combo). */
  private subtotal(list: z.infer<typeof items>): number {
    let total = 0;
    for (const item of list) {
      const p = this.deps.products.get(item.productId);
      if (!p.active) throw new AppError(`Produto "${p.name}" está fora do cardápio`);
      let unit = p.priceCents;
      for (const c of item.choices) {
        const option = p.comboGroups.find((g) => g.id === c.groupId)?.options.find((o) => o.productId === c.productId);
        if (!option) throw new AppError(`Escolha inválida em "${p.name}"`);
        unit += option.extraPriceCents;
      }
      total += unit * item.quantity;
    }
    return total;
  }

  /**
   * Recusa os pedidos do site que esperam a equipe há mais de 2 h (nenhum item enviado à
   * cozinha). Nada foi cobrado nem baixado do estoque; o cliente vê "Não aceito pela loja" e o
   * cupom volta a ficar livre. Na trilha entra como cancelamento sem usuário (automático).
   */
  expireStale(now = Date.now()): number {
    const cutoff = new Date(now - ONLINE_AUTO_REJECT_MS).toISOString();
    const ids = this.db
      .prepare(
        `SELECT o.id FROM orders o
         WHERE o.source = 'cliente' AND o.type != 'mesa' AND o.status = 'aberto' AND o.created_at < ? AND ${NOT_ACCEPTED_SQL}`,
      )
      .all(cutoff) as { id: number }[];
    // Um item que já foi à cozinha (sent_at), mesmo cancelado depois (troca de prato), quer dizer
    // que a loja aceitou: esse pedido nunca é recusado sozinho (NOT_ACCEPTED_SQL / wasAccepted).
    let n = 0;
    for (const { id } of ids) {
      try {
        this.deps.orders.rejectCustomerOrder(id, { reason: AUTO_REJECT_REASON }, null, { automatic: true });
        n++;
      } catch (err) {
        // Cada recusa é uma transação própria: a falha de uma não desfaz as outras. Só o id no log.
        console.error(`Recusa automática do pedido #${id} falhou:`, err instanceof Error ? err.message : err);
      }
    }
    return n;
  }

  /** Pedidos online esperando a equipe (nenhum item enviado), no total e por telefone. */
  private waiting(): { total: number; byPhone: Map<string, number> } {
    const rows = this.db
      .prepare(
        `SELECT o.customer_phone AS phone, COUNT(*) AS n FROM orders o
         WHERE o.source = 'cliente' AND o.type != 'mesa' AND o.status = 'aberto' AND ${NOT_ACCEPTED_SQL}
         GROUP BY o.customer_phone`,
      )
      .all() as Row[];
    return { total: rows.reduce((s, r) => s + r.n, 0), byPhone: new Map(rows.map((r) => [r.phone, r.n])) };
  }
}

const COUPON_SELECT = `SELECT c.*,
  (SELECT COUNT(*) FROM orders o WHERE o.coupon_id = c.id AND o.status != 'cancelado') AS uses
  FROM coupons c`;

function toCoupon(r: Row): Coupon {
  return {
    id: r.id,
    code: r.code,
    kind: r.kind,
    value: r.value,
    minOrderCents: r.min_order_cents,
    validUntil: r.valid_until,
    maxUses: r.max_uses,
    uses: r.uses,
    active: !!r.active,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toOnlineView(o: Order): OnlineOrderView {
  const base = toCustomerView(o);
  return {
    ...base,
    status: base.status as CustomerOrderStatus,
    type: o.type === "delivery" ? "delivery" : "retirada",
    subtotalCents: o.totals.subtotalCents,
    deliveryFeeCents: o.totals.deliveryFeeCents,
    discountCents: o.totals.discountCents,
    tipCents: o.totals.tipCents,
    paymentPreference: o.online?.paymentPreference ?? null,
    changeForCents: o.online?.changeForCents ?? null,
  };
}

function brl(c: number): string {
  return (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
