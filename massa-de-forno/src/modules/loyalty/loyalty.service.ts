import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { addDays, nowIso, today } from "../../shared/dates.js";
import { cents } from "../../shared/validation.js";
import type { ProductsService } from "../products/products.service.js";
import type { CustomersService } from "../customers/customers.service.js";
import type { AuthUser } from "../../shared/auth.js";
import { AuditService } from "../audit/audit.service.js";

export const loyaltySettingsSchema = z.object({
  active: z.boolean().optional(),
  /** Quantas compras (carimbos) completam o cartão. */
  stampsRequired: z.number().int().min(2).max(50).optional(),
  /** Valor mínimo da compra para ganhar o carimbo. */
  minPurchaseCents: cents.optional(),
  /** Produto que o cliente ganha ao completar o cartão (precisa ser um produto simples). */
  rewardProductId: z.number().int().positive().nullable().optional(),
  /** O prêmio vence N dias depois de liberado (null = não vence). */
  rewardValidDays: z.number().int().positive().nullable().optional(),
});

export interface LoyaltySettings {
  active: boolean;
  stampsRequired: number;
  minPurchaseCents: number;
  rewardProductId: number | null;
  rewardProductName: string | null;
  rewardValidDays: number | null;
  updatedAt: string;
}

export interface LoyaltyReward {
  id: number;
  customerId: number;
  productId: number;
  productName: string;
  status: "disponivel" | "resgatado";
  /** Calculado: disponível, mas a validade já passou. */
  expired: boolean;
  expiresAt: string | null;
  orderId: number | null;
  createdAt: string;
  redeemedAt: string | null;
}

export interface LoyaltyCard {
  customerId: number;
  customerName: string;
  programActive: boolean;
  /** O cliente aceitou participar (sem isso não ganha carimbo nem resgata). */
  consent: boolean;
  /** Carimbos do cartão atual (ainda não viraram prêmio). */
  stamps: number;
  stampsRequired: number;
  stampsToNextReward: number;
  /** Prêmios disponíveis para resgate (não vencidos). */
  availableRewards: LoyaltyReward[];
  totalStamps: number;
  redeemedRewards: number;
  /** O que revogar o consentimento apagaria agora (carimbos e prêmios não resgatados). */
  revokeWouldRemove: { stamps: number; rewards: number };
}

type Row = Record<string, any>;

/**
 * Protótipo de fidelidade no formato "cartão carimbo": cada compra paga de
 * um cliente identificado (valor >= mínimo) ganha um carimbo; ao juntar N
 * carimbos, o cliente ganha o produto-prêmio, resgatado num pedido a preço zero.
 */
export class LoyaltyService {
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    private readonly deps: { products: ProductsService; customers: CustomersService; audit?: AuditService },
  ) {
    this.audit = deps.audit ?? new AuditService(db);
  }

  settings(): LoyaltySettings {
    const r = this.db
      .prepare(
        `SELECT s.*, p.name AS product_name FROM loyalty_settings s
         LEFT JOIN products p ON p.id = s.reward_product_id WHERE s.id = 1`,
      )
      .get() as Row;
    return {
      active: r.active === 1,
      stampsRequired: r.stamps_required,
      minPurchaseCents: r.min_purchase_cents,
      rewardProductId: r.reward_product_id,
      rewardProductName: r.product_name ?? null,
      rewardValidDays: r.reward_valid_days,
      updatedAt: r.updated_at,
    };
  }

  /**
   * Mudanças valem para os próximos carimbos; prêmios já liberados não mudam. Entra na trilha
   * com os campos que mudaram (antes e depois).
   */
  updateSettings(input: z.input<typeof loyaltySettingsSchema>, actor?: AuthUser): LoyaltySettings {
    const d = loyaltySettingsSchema.parse(input);
    const c = this.settings();
    const productId = d.rewardProductId === undefined ? c.rewardProductId : d.rewardProductId;
    const active = d.active ?? c.active;
    if (productId !== null) {
      const product = this.deps.products.get(productId);
      if (product.kind !== "simples") throw new AppError("O prêmio precisa ser um produto simples (não combo)");
    }
    if (active && productId === null) throw new AppError("Escolha o produto-prêmio antes de ativar a fidelidade");
    return transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE loyalty_settings SET active = ?, stamps_required = ?, min_purchase_cents = ?, reward_product_id = ?,
             reward_valid_days = ?, updated_at = ?
           WHERE id = 1`,
        )
        .run(
          active ? 1 : 0,
          d.stampsRequired ?? c.stampsRequired,
          d.minPurchaseCents ?? c.minPurchaseCents,
          productId,
          d.rewardValidDays === undefined ? c.rewardValidDays : d.rewardValidDays,
          nowIso(),
        );
      const after = this.settings();
      const changes: Record<string, unknown> = {};
      for (const k of ["active", "stampsRequired", "minPurchaseCents", "rewardProductId", "rewardValidDays"] as const) {
        if (after[k] !== c[k]) changes[k] = { from: c[k], to: after[k] };
      }
      if (Object.keys(changes).length) {
        this.audit.record({ userId: actor?.id, action: "fidelidade.config", entity: "fidelidade", details: changes });
      }
      return after;
    });
  }

  /** `viewer` garçom/caixa: cliente inativo dá 404 (mesma regra de GET /customers/:id). */
  card(customerId: number, viewer?: AuthUser): LoyaltyCard {
    const customer = this.deps.customers.get(customerId, viewer);
    const s = this.settings();
    const stamps = this.pendingStamps(customerId);
    const total = this.db.prepare("SELECT COUNT(*) AS n FROM loyalty_stamps WHERE customer_id = ?").get(customerId) as Row;
    const rewards = this.rewards(customerId);
    const preview = this.deps.customers.loyaltyCleanupPreview(customerId);
    return {
      customerId,
      customerName: customer.name,
      programActive: s.active,
      consent: this.deps.customers.hasLoyaltyConsent(customerId),
      stamps,
      stampsRequired: s.stampsRequired,
      stampsToNextReward: Math.max(0, s.stampsRequired - stamps),
      availableRewards: rewards.filter((r) => r.status === "disponivel" && !r.expired),
      totalStamps: total.n,
      redeemedRewards: rewards.filter((r) => r.status === "resgatado").length,
      revokeWouldRemove: { stamps: preview.stampsRemoved, rewards: preview.rewardsRemoved },
    };
  }

  rewards(customerId: number, viewer?: AuthUser): LoyaltyReward[] {
    if (viewer) this.deps.customers.get(customerId, viewer); // inativo = 404 para garçom/caixa
    return (
      this.db
        .prepare(
          `SELECT r.*, p.name AS product_name FROM loyalty_rewards r JOIN products p ON p.id = r.product_id
           WHERE r.customer_id = ? ORDER BY r.id DESC`,
        )
        .all(customerId) as Row[]
    ).map(toReward);
  }

  getReward(id: number): LoyaltyReward {
    const row = this.db
      .prepare(
        `SELECT r.*, p.name AS product_name FROM loyalty_rewards r JOIN products p ON p.id = r.product_id WHERE r.id = ?`,
      )
      .get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Prêmio", id);
    return toReward(row);
  }

  /**
   * Chamado quando uma venda é paga (pedido de balcão/delivery ou conta de mesa).
   * Dá o carimbo e, se o cartão completar, libera o prêmio. Devolve o prêmio
   * liberado agora, se houver. Só para cliente que deu **consentimento** para a fidelidade
   * (LGPD: finalidade separada do pedido); sem ele, a venda não gera carimbo.
   */
  registerSale(sale: { customerId: number | null; orderId?: number; billId?: number; totalCents: number }): LoyaltyReward | null {
    const s = this.settings();
    if (!s.active || !sale.customerId || sale.totalCents < s.minPurchaseCents || s.rewardProductId === null) return null;
    if (!this.deps.customers.hasLoyaltyConsent(sale.customerId)) return null;
    return transaction(this.db, () => {
      const now = nowIso();
      this.db
        .prepare(
          "INSERT INTO loyalty_stamps (customer_id, order_id, bill_id, amount_cents, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(sale.customerId, sale.orderId ?? null, sale.billId ?? null, sale.totalCents, now);
      if (this.pendingStamps(sale.customerId!) < s.stampsRequired) return null;

      const expiresAt = s.rewardValidDays ? addDays(today(), s.rewardValidDays) : null;
      const rewardId = Number(
        this.db
          .prepare("INSERT INTO loyalty_rewards (customer_id, product_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
          .run(sale.customerId, s.rewardProductId, expiresAt, now).lastInsertRowid,
      );
      // os carimbos mais antigos completam o cartão
      this.db
        .prepare(
          `UPDATE loyalty_stamps SET reward_id = ? WHERE id IN (
             SELECT id FROM loyalty_stamps WHERE customer_id = ? AND reward_id IS NULL ORDER BY id LIMIT ?)`,
        )
        .run(rewardId, sale.customerId, s.stampsRequired);
      return this.getReward(rewardId);
    });
  }

  /** Confere se o prêmio pode ser resgatado por este cliente agora. */
  assertRedeemable(rewardId: number, customerId: number): LoyaltyReward {
    const r = this.getReward(rewardId);
    if (r.customerId !== customerId) throw new AppError("Este prêmio é de outro cliente");
    if (!this.deps.customers.hasLoyaltyConsent(customerId)) {
      throw new ConflictError("O cliente não aceitou participar da fidelidade (ou revogou): registre o consentimento antes do resgate");
    }
    if (r.status !== "disponivel") throw new ConflictError(`Prêmio ${rewardId} já foi resgatado`);
    if (r.expired) throw new ConflictError(`Prêmio ${rewardId} venceu em ${r.expiresAt}`);
    return r;
  }

  /** Uso interno (pedidos): marca o prêmio como resgatado no item do pedido. */
  markRedeemed(rewardId: number, orderId: number, orderItemId: number): void {
    this.db
      .prepare(
        "UPDATE loyalty_rewards SET status = 'resgatado', order_id = ?, order_item_id = ?, redeemed_at = ? WHERE id = ?",
      )
      .run(orderId, orderItemId, nowIso(), rewardId);
  }

  /**
   * Uso interno (pedidos): item do prêmio removido ou cancelado -> o prêmio volta a ficar
   * disponível. Se o cliente não tem (mais) consentimento, o prêmio é apagado com os carimbos
   * que o formaram, em vez de voltar (LGPD: sem consentimento, a fidelidade não guarda nada novo).
   */
  releaseByItem(orderItemId: number): void {
    this.release("order_item_id = ?", orderItemId);
  }

  /** Uso interno (pedidos): pedido cancelado -> prêmios resgatados nele voltam (ou somem, sem consentimento). */
  releaseByOrder(orderId: number): void {
    this.release("order_id = ?", orderId);
  }

  private release(where: string, id: number): void {
    const rows = this.db.prepare(`SELECT id, customer_id FROM loyalty_rewards WHERE ${where}`).all(id) as Row[];
    for (const r of rows) {
      if (this.deps.customers.hasLoyaltyConsent(r.customer_id)) {
        this.db
          .prepare("UPDATE loyalty_rewards SET status = 'disponivel', order_id = NULL, order_item_id = NULL, redeemed_at = NULL WHERE id = ?")
          .run(r.id);
      } else {
        this.db.prepare("DELETE FROM loyalty_stamps WHERE reward_id = ?").run(r.id);
        this.db.prepare("DELETE FROM loyalty_rewards WHERE id = ?").run(r.id);
      }
    }
  }

  private pendingStamps(customerId: number): number {
    return (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM loyalty_stamps WHERE customer_id = ? AND reward_id IS NULL")
        .get(customerId) as Row
    ).n;
  }
}

function toReward(r: Row): LoyaltyReward {
  return {
    id: r.id,
    customerId: r.customer_id,
    productId: r.product_id,
    productName: r.product_name,
    status: r.status,
    expired: r.status === "disponivel" && r.expires_at !== null && r.expires_at < today(),
    expiresAt: r.expires_at,
    orderId: r.order_id,
    createdAt: r.created_at,
    redeemedAt: r.redeemed_at,
  };
}
