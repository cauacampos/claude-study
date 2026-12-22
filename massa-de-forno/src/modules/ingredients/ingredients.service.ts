import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { addDays, nowIso, today } from "../../shared/dates.js";
import { cents, dateOnly } from "../../shared/validation.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuthUser } from "../../shared/auth.js";

// ---------------------------------------------------------------------------
// Unidades e conversão
// ---------------------------------------------------------------------------
export const UNITS = ["kg", "g", "l", "ml", "un"] as const;
export type Unit = (typeof UNITS)[number];

/** Conversões padrão: quanto 1 [unidade] vale na unidade de estoque. */
const STANDARD_FACTORS: Record<string, Record<string, number>> = {
  kg: { g: 0.001 },
  g: { kg: 1000 },
  l: { ml: 0.001 },
  ml: { l: 1000 },
};

/** Arredonda quantidades para evitar lixo de ponto flutuante (0.30000000000000004). */
export function roundQty(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

const unitName = z.string().trim().toLowerCase().min(1);

export const unitSchema = z.object({
  name: unitName,
  factor: z.number().positive(),
});

// ---------------------------------------------------------------------------
// Tipos e validações
// ---------------------------------------------------------------------------
export const createIngredientSchema = z.object({
  name: z.string().trim().min(1),
  unit: z.enum(UNITS),
  stockQuantity: z.number().nonnegative().default(0),
  minStock: z.number().nonnegative().default(0),
  maxStock: z.number().positive().nullable().optional(),
  costPerUnitCents: cents.default(0),
  preferredSupplierId: z.number().int().positive().nullable().optional(),
  purchaseUnit: unitName.nullable().optional(),
  /** Unidades de compra (ex.: [{ name: "caixa", factor: 5 }]). */
  units: z.array(unitSchema).default([]),
});

export const updateIngredientSchema = z.object({
  name: z.string().trim().min(1).optional(),
  unit: z.enum(UNITS).optional(),
  minStock: z.number().nonnegative().optional(),
  maxStock: z.number().positive().nullable().optional(),
  costPerUnitCents: cents.optional(),
  preferredSupplierId: z.number().int().positive().nullable().optional(),
  purchaseUnit: unitName.nullable().optional(),
  active: z.boolean().optional(),
});

/**
 * Movimentação manual de estoque:
 * - entrada: compra/recebimento (soma ao estoque e cria um lote)
 * - saida:   perda, quebra, vencimento (subtrai do estoque, do lote que vence antes)
 * - ajuste:  inventário — informa a quantidade CONTADA e o sistema calcula a diferença
 * O tipo "consumo" é exclusivo do sistema (baixa automática pelos pedidos).
 * A quantidade pode vir em outra unidade (`unit`): ex. 500 "g" de um insumo em kg,
 * ou 2 "caixa" se a caixa estiver cadastrada.
 */
export const movementSchema = z.object({
  type: z.enum(["entrada", "saida", "ajuste"]),
  quantity: z.number().nonnegative(),
  unit: unitName.optional(),
  reason: z.string().trim().optional(),
  // Na entrada: custo por unidade INFORMADA (atualiza o custo do insumo), validade e lote.
  costPerUnitCents: cents.optional(),
  expiresAt: dateOnly.optional(),
  batchCode: z.string().trim().optional(),
});

export const discardSchema = z.object({ reason: z.string().trim().optional() });

export type CreateIngredientInput = z.input<typeof createIngredientSchema>;
export type MovementInput = z.input<typeof movementSchema>;
export type MovementType = "entrada" | "saida" | "ajuste" | "consumo";

export interface IngredientUnit {
  name: string;
  /** Quanto 1 unidade vale na unidade de estoque do insumo. */
  factor: number;
}

export interface Ingredient {
  id: number;
  name: string;
  unit: Unit;
  stockQuantity: number;
  minStock: number;
  maxStock: number | null;
  costPerUnitCents: number;
  preferredSupplierId: number | null;
  purchaseUnit: string | null;
  units: IngredientUnit[];
  /** Validade mais próxima entre os lotes com saldo. */
  nextExpiry: string | null;
  active: boolean;
  lowStock: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IngredientMovement {
  id: number;
  ingredientId: number;
  type: MovementType;
  quantity: number;
  reason: string | null;
  orderId: number | null;
  purchaseOrderId: number | null;
  batchId: number | null;
  /** Valor da movimentação ao custo dos lotes (negativo nas saídas). Base do CMV real. */
  costCents: number;
  createdAt: string;
}

export interface Batch {
  id: number;
  ingredientId: number;
  ingredientName: string;
  unit: Unit;
  code: string | null;
  quantity: number;
  remaining: number;
  expiresAt: string | null;
  /** Calculado: validade já passou. */
  expired: boolean;
  /** Dias até vencer (negativo = vencido há N dias). */
  daysToExpire: number | null;
  unitCostCents: number;
  purchaseOrderId: number | null;
  receivedAt: string;
  discardedAt: string | null;
}

/** Dados de uma entrada vinda de outro módulo (ex.: recebimento de compra). */
export interface ReceiveInput {
  quantity: number; // na unidade de estoque
  unitCostCents: number; // por unidade de estoque
  expiresAt?: string | null;
  batchCode?: string | null;
  purchaseOrderId?: number | null;
  reason: string;
}

type Row = Record<string, any>;

function toMovement(r: Row): IngredientMovement {
  return {
    id: r.id,
    ingredientId: r.ingredient_id,
    type: r.type,
    quantity: r.quantity,
    reason: r.reason,
    orderId: r.order_id,
    purchaseOrderId: r.purchase_order_id,
    batchId: r.batch_id,
    costCents: r.cost_cents,
    createdAt: r.created_at,
  };
}

function daysBetween(fromDate: string, toDate: string): number {
  return Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000);
}

function toBatch(r: Row): Batch {
  const t = today();
  return {
    id: r.id,
    ingredientId: r.ingredient_id,
    ingredientName: r.ingredient_name,
    unit: r.ingredient_unit,
    code: r.code,
    quantity: r.quantity,
    remaining: r.remaining,
    expiresAt: r.expires_at,
    expired: r.expires_at !== null && r.expires_at < t,
    daysToExpire: r.expires_at === null ? null : daysBetween(t, r.expires_at),
    unitCostCents: r.unit_cost_cents,
    purchaseOrderId: r.purchase_order_id,
    receivedAt: r.received_at,
    discardedAt: r.discarded_at,
  };
}

const BATCH_SELECT = `
  SELECT b.*, i.name AS ingredient_name, i.unit AS ingredient_unit
  FROM ingredient_batches b JOIN ingredients i ON i.id = b.ingredient_id`;

/** Ordem de consumo: vence antes sai antes; sem validade por último; empate = mais antigo. */
const FEFO_ORDER = "ORDER BY expires_at IS NULL, expires_at, id";

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------
export class IngredientsService {
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    opts: { audit?: AuditService } = {},
  ) {
    this.audit = opts.audit ?? new AuditService(db);
  }

  list(filters: { lowStock?: boolean; includeInactive?: boolean } = {}): Ingredient[] {
    const where: string[] = [];
    if (!filters.includeInactive) where.push("active = 1");
    if (filters.lowStock) where.push("stock_quantity <= min_stock");
    const sql = `SELECT * FROM ingredients ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY name`;
    return (this.db.prepare(sql).all() as Row[]).map((r) => this.toIngredient(r));
  }

  get(id: number): Ingredient {
    const row = this.db.prepare("SELECT * FROM ingredients WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Insumo", id);
    return this.toIngredient(row);
  }

  create(input: CreateIngredientInput): Ingredient {
    const data = createIngredientSchema.parse(input);
    this.ensureUniqueName(data.name);
    if (data.preferredSupplierId) this.assertSupplier(data.preferredSupplierId);
    const now = nowIso();
    return transaction(this.db, () => {
      // O insumo nasce com estoque 0; o estoque inicial entra como movimentação,
      // para que o histórico sempre explique o saldo atual.
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO ingredients (name, unit, stock_quantity, min_stock, max_stock, cost_per_unit_cents,
             preferred_supplier_id, created_at, updated_at)
           VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          data.name,
          data.unit,
          data.minStock,
          data.maxStock ?? null,
          data.costPerUnitCents,
          data.preferredSupplierId ?? null,
          now,
          now,
        );
      const id = Number(lastInsertRowid);
      if (data.units.length) this.setUnits(id, data.units);
      if (data.purchaseUnit) this.update(id, { purchaseUnit: data.purchaseUnit });
      if (data.stockQuantity > 0) {
        this.receive(id, { quantity: data.stockQuantity, unitCostCents: data.costPerUnitCents, reason: "Estoque inicial" });
      }
      return this.get(id);
    });
  }

  /** Custo digitado à mão (PATCH) entra na trilha (antes e depois); o do recebimento de compra fica no pedido de compra. */
  update(id: number, input: z.input<typeof updateIngredientSchema>, actor?: AuthUser): Ingredient {
    const data = updateIngredientSchema.parse(input);
    const current = this.get(id);
    if (data.name && data.name !== current.name) this.ensureUniqueName(data.name);
    if (data.unit && data.unit !== current.unit && this.hasHistory(id)) {
      // Mudar kg -> g depois de ter movimentações deixaria saldo, lotes e fichas técnicas errados.
      throw new ConflictError("Não é possível mudar a unidade de um insumo que já tem movimentações");
    }
    if (data.preferredSupplierId) this.assertSupplier(data.preferredSupplierId);
    const unit = data.unit ?? current.unit;
    const purchaseUnit = data.purchaseUnit === undefined ? current.purchaseUnit : data.purchaseUnit;
    if (purchaseUnit) this.factorFor(id, unit, purchaseUnit, current.name);
    return transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE ingredients SET name = ?, unit = ?, min_stock = ?, max_stock = ?, cost_per_unit_cents = ?,
             preferred_supplier_id = ?, purchase_unit = ?, active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.name ?? current.name,
          unit,
          data.minStock ?? current.minStock,
          data.maxStock === undefined ? current.maxStock : data.maxStock,
          data.costPerUnitCents ?? current.costPerUnitCents,
          data.preferredSupplierId === undefined ? current.preferredSupplierId : data.preferredSupplierId,
          purchaseUnit,
          (data.active ?? current.active) ? 1 : 0,
          nowIso(),
          id,
        );
      if (data.costPerUnitCents !== undefined && data.costPerUnitCents !== current.costPerUnitCents) {
        this.audit.record({
          userId: actor?.id,
          action: "insumo.custo",
          entity: "insumo",
          entityId: id,
          details: { fromCents: current.costPerUnitCents, toCents: data.costPerUnitCents },
        });
      }
      return this.get(id);
    });
  }

  // -------------------------------------------------------------------------
  // Unidades de compra
  // -------------------------------------------------------------------------

  /** Substitui as unidades de compra do insumo. */
  setUnits(id: number, input: z.input<typeof unitSchema>[]): Ingredient {
    const units = z.array(unitSchema).parse(input);
    const ingredient = this.get(id);
    const names = new Set<string>();
    for (const u of units) {
      if (u.name === ingredient.unit || STANDARD_FACTORS[ingredient.unit]?.[u.name] !== undefined) {
        throw new AppError(`"${u.name}" já é convertida automaticamente para ${ingredient.unit}`);
      }
      if (names.has(u.name)) throw new AppError(`Unidade "${u.name}" repetida`);
      names.add(u.name);
    }
    return transaction(this.db, () => {
      this.db.prepare("DELETE FROM ingredient_units WHERE ingredient_id = ?").run(id);
      const insert = this.db.prepare("INSERT INTO ingredient_units (ingredient_id, name, factor) VALUES (?, ?, ?)");
      for (const u of units) insert.run(id, u.name, u.factor);
      if (ingredient.purchaseUnit && !this.isKnownUnit(id, ingredient.unit, ingredient.purchaseUnit)) {
        this.db.prepare("UPDATE ingredients SET purchase_unit = NULL WHERE id = ?").run(id);
      }
      return this.get(id);
    });
  }

  /**
   * Quanto 1 [unit] vale na unidade de estoque do insumo.
   * Ex.: Queijo em kg -> unitFactor("g") = 0.001; unitFactor("caixa") = 5 (se cadastrada).
   */
  unitFactor(id: number, unit: string): number {
    const ingredient = this.get(id);
    return this.factorFor(id, ingredient.unit, unit.trim().toLowerCase(), ingredient.name);
  }

  /** Converte uma quantidade em qualquer unidade conhecida para a unidade de estoque. */
  toStockQuantity(id: number, quantity: number, unit?: string): number {
    if (!unit) return quantity;
    return roundQty(quantity * this.unitFactor(id, unit));
  }

  private factorFor(id: number, stockUnit: string, unit: string, ingredientName: string): number {
    if (unit === stockUnit) return 1;
    const standard = STANDARD_FACTORS[stockUnit]?.[unit];
    if (standard !== undefined) return standard;
    const row = this.db
      .prepare("SELECT factor FROM ingredient_units WHERE ingredient_id = ? AND name = ?")
      .get(id, unit) as Row | undefined;
    if (!row) {
      throw new AppError(`Unidade "${unit}" não cadastrada para ${ingredientName} (estoque em ${stockUnit})`);
    }
    return row.factor;
  }

  private isKnownUnit(id: number, stockUnit: string, unit: string): boolean {
    try {
      this.factorFor(id, stockUnit, unit, "");
      return true;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Movimentações
  // -------------------------------------------------------------------------

  /** Registra uma movimentação manual e atualiza o saldo do insumo. */
  addMovement(id: number, input: MovementInput): { ingredient: Ingredient; movement: IngredientMovement } {
    const data = movementSchema.parse(input);
    return transaction(this.db, () => {
      const ingredient = this.get(id);
      const factor = data.unit ? this.unitFactor(id, data.unit) : 1;
      const quantity = roundQty(data.quantity * factor);
      let movementId: number;
      switch (data.type) {
        case "entrada": {
          if (quantity <= 0) throw new AppError("A quantidade da entrada deve ser maior que zero");
          // custo informado por unidade da movimentação -> custo por unidade de estoque
          const unitCost =
            data.costPerUnitCents !== undefined ? Math.round(data.costPerUnitCents / factor) : ingredient.costPerUnitCents;
          movementId = this.receive(id, {
            quantity,
            unitCostCents: unitCost,
            expiresAt: data.expiresAt,
            batchCode: data.batchCode,
            reason: data.reason ?? "Entrada manual",
            updateCost: data.costPerUnitCents !== undefined,
          });
          break;
        }
        case "saida":
          if (quantity <= 0) throw new AppError("A quantidade da saída deve ser maior que zero");
          if (quantity > ingredient.stockQuantity) {
            throw new AppError(
              `Estoque insuficiente de ${ingredient.name}: disponível ${ingredient.stockQuantity} ${ingredient.unit}`,
            );
          }
          movementId = this.withdraw(id, "saida", quantity, data.reason ?? null, null);
          break;
        case "ajuste": {
          const delta = roundQty(quantity - ingredient.stockQuantity);
          if (delta >= 0) {
            movementId = this.insertMovement(id, "ajuste", delta, data.reason ?? "Inventário", {
              costCents: Math.round(delta * ingredient.costPerUnitCents),
            });
            if (delta > 0) this.createBatch(id, { quantity: delta, unitCostCents: ingredient.costPerUnitCents }, null);
          } else {
            movementId = this.withdraw(id, "ajuste", -delta, data.reason ?? "Inventário", null);
          }
          break;
        }
      }
      return { ingredient: this.get(id), movement: this.getMovement(movementId) };
    });
  }

  listMovements(id: number): IngredientMovement[] {
    this.get(id);
    return (
      this.db
        .prepare("SELECT * FROM ingredient_movements WHERE ingredient_id = ? ORDER BY id DESC")
        .all(id) as Row[]
    ).map(toMovement);
  }

  /**
   * Entrada de mercadoria: soma ao estoque e cria um lote. Usada pela entrada
   * manual e pelo recebimento de pedidos de compra. Devolve o id da movimentação.
   */
  receive(id: number, input: ReceiveInput & { updateCost?: boolean }): number {
    return transaction(this.db, () => {
      const quantity = roundQty(input.quantity);
      const movementId = this.insertMovement(id, "entrada", quantity, input.reason, {
        purchaseOrderId: input.purchaseOrderId ?? null,
        costCents: Math.round(quantity * input.unitCostCents),
      });
      // o lote é criado depois da movimentação, para saber quanto do estoque ele cobre
      const batchId = this.createBatch(id, input, input.purchaseOrderId ?? null);
      this.db.prepare("UPDATE ingredient_movements SET batch_id = ? WHERE id = ?").run(batchId, movementId);
      if (input.updateCost ?? true) {
        // custo do insumo = preço da última compra
        this.db.prepare("UPDATE ingredients SET cost_per_unit_cents = ? WHERE id = ?").run(input.unitCostCents, id);
      }
      return movementId;
    });
  }

  /**
   * Baixa automática de estoque feita pelos pedidos (tipo "consumo").
   * Não bloqueia por falta de estoque: o prato já foi vendido. O saldo pode
   * ficar negativo, o que sinaliza que o estoque físico precisa de ajuste.
   */
  consume(ingredientId: number, quantity: number, orderId: number): void {
    this.withdraw(ingredientId, "consumo", quantity, `Pedido #${orderId}`, orderId);
  }

  // -------------------------------------------------------------------------
  // Lotes e validade
  // -------------------------------------------------------------------------

  listBatches(id: number, filters: { includeEmpty?: boolean } = {}): Batch[] {
    this.get(id);
    const where = filters.includeEmpty ? "" : "AND b.remaining > 0";
    return (
      this.db
        .prepare(`${BATCH_SELECT} WHERE b.ingredient_id = ? ${where} ORDER BY b.expires_at IS NULL, b.expires_at, b.id`)
        .all(id) as Row[]
    ).map(toBatch);
  }

  getBatch(batchId: number): Batch {
    const row = this.db.prepare(`${BATCH_SELECT} WHERE b.id = ?`).get(batchId) as Row | undefined;
    if (!row) throw new NotFoundError("Lote", batchId);
    return toBatch(row);
  }

  /** Lotes com saldo que vencem em até `days` dias (inclui os já vencidos). */
  expiring(days = 7): Batch[] {
    const limit = addDays(today(), days);
    return (
      this.db
        .prepare(
          `${BATCH_SELECT} WHERE b.remaining > 0 AND b.expires_at IS NOT NULL AND b.expires_at <= ?
           ORDER BY b.expires_at, b.id`,
        )
        .all(limit) as Row[]
    ).map(toBatch);
  }

  /** Descarta o que sobrou de um lote (ex.: venceu): saída do estoque tirando exatamente deste lote. */
  discardBatch(batchId: number, input: z.input<typeof discardSchema> = {}): Batch {
    const data = discardSchema.parse(input);
    return transaction(this.db, () => {
      const batch = this.getBatch(batchId);
      if (batch.remaining <= 0) throw new ConflictError(`Lote ${batchId} já não tem saldo`);
      const reason =
        data.reason ?? (batch.expired ? `Lote ${batch.code ?? batchId} vencido em ${batch.expiresAt}` : `Descarte do lote ${batch.code ?? batchId}`);
      this.db
        .prepare("UPDATE ingredient_batches SET remaining = 0, discarded_at = ? WHERE id = ?")
        .run(nowIso(), batchId);
      this.insertMovement(batch.ingredientId, "saida", -batch.remaining, reason, {
        batchId,
        costCents: -Math.round(batch.remaining * batch.unitCostCents),
      });
      return this.getBatch(batchId);
    });
  }

  // -------------------------------------------------------------------------
  // Internos
  // -------------------------------------------------------------------------

  /**
   * Cria o lote de uma entrada JÁ lançada no estoque. Se o estoque estava
   * negativo (consumo sem lote), parte da entrada só cobre esse buraco: o lote
   * fica apenas com o que sobrou, para a soma dos lotes nunca passar do estoque.
   */
  private createBatch(
    id: number,
    input: { quantity: number; unitCostCents: number; expiresAt?: string | null; batchCode?: string | null },
    purchaseOrderId: number | null,
  ): number {
    const quantity = roundQty(input.quantity);
    const s = this.db
      .prepare(
        `SELECT i.stock_quantity AS stock,
                (SELECT COALESCE(SUM(remaining), 0) FROM ingredient_batches WHERE ingredient_id = i.id) AS in_batches
         FROM ingredients i WHERE i.id = ?`,
      )
      .get(id) as Row;
    const remaining = Math.max(0, Math.min(quantity, roundQty(s.stock - s.in_batches)));
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO ingredient_batches (ingredient_id, code, quantity, remaining, expires_at, unit_cost_cents,
           purchase_order_id, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.batchCode ?? null,
        quantity,
        remaining,
        input.expiresAt ?? null,
        input.unitCostCents,
        purchaseOrderId,
        nowIso(),
      );
    return Number(lastInsertRowid);
  }

  /** Tira do estoque e dos lotes, primeiro do que vence antes (FEFO). */
  private withdraw(id: number, type: MovementType, quantity: number, reason: string | null, orderId: number | null): number {
    let left = roundQty(quantity);
    let cost = 0;
    const batches = this.db
      .prepare(
        `SELECT id, remaining, unit_cost_cents FROM ingredient_batches WHERE ingredient_id = ? AND remaining > 0 ${FEFO_ORDER}`,
      )
      .all(id) as Row[];
    const update = this.db.prepare("UPDATE ingredient_batches SET remaining = ? WHERE id = ?");
    for (const b of batches) {
      if (left <= 0) break;
      const take = Math.min(left, b.remaining);
      update.run(roundQty(b.remaining - take), b.id);
      cost += take * b.unit_cost_cents;
      left = roundQty(left - take);
    }
    // Se os lotes não cobrem (estoque sem lote ou saldo negativo), o estoque baixa assim mesmo,
    // e o que faltou é custeado pelo custo atual do insumo.
    if (left > 0) {
      const current = this.db.prepare("SELECT cost_per_unit_cents FROM ingredients WHERE id = ?").get(id) as Row;
      cost += left * current.cost_per_unit_cents;
    }
    return this.insertMovement(id, type, -roundQty(quantity), reason, { orderId, costCents: -Math.round(cost) });
  }

  private insertMovement(
    ingredientId: number,
    type: MovementType,
    delta: number,
    reason: string | null,
    refs: { orderId?: number | null; purchaseOrderId?: number | null; batchId?: number | null; costCents?: number },
  ): number {
    const now = nowIso();
    const current = this.db.prepare("SELECT stock_quantity FROM ingredients WHERE id = ?").get(ingredientId) as Row;
    this.db
      .prepare("UPDATE ingredients SET stock_quantity = ?, updated_at = ? WHERE id = ?")
      .run(roundQty(current.stock_quantity + delta), now, ingredientId);
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO ingredient_movements (ingredient_id, type, quantity, reason, order_id, purchase_order_id, batch_id,
           cost_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ingredientId,
        type,
        delta,
        reason,
        refs.orderId ?? null,
        refs.purchaseOrderId ?? null,
        refs.batchId ?? null,
        refs.costCents ?? 0,
        now,
      );
    return Number(lastInsertRowid);
  }

  private getMovement(id: number): IngredientMovement {
    return toMovement(this.db.prepare("SELECT * FROM ingredient_movements WHERE id = ?").get(id) as Row);
  }

  private toIngredient(r: Row): Ingredient {
    const units = (
      this.db.prepare("SELECT name, factor FROM ingredient_units WHERE ingredient_id = ? ORDER BY name").all(r.id) as Row[]
    ).map((u) => ({ name: u.name as string, factor: u.factor as number }));
    const expiry = this.db
      .prepare("SELECT MIN(expires_at) AS e FROM ingredient_batches WHERE ingredient_id = ? AND remaining > 0")
      .get(r.id) as Row;
    return {
      id: r.id,
      name: r.name,
      unit: r.unit,
      stockQuantity: r.stock_quantity,
      minStock: r.min_stock,
      maxStock: r.max_stock,
      costPerUnitCents: r.cost_per_unit_cents,
      preferredSupplierId: r.preferred_supplier_id,
      purchaseUnit: r.purchase_unit,
      units,
      nextExpiry: expiry.e ?? null,
      active: r.active === 1,
      lowStock: r.stock_quantity <= r.min_stock,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private hasHistory(id: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM ingredient_movements WHERE ingredient_id = ? LIMIT 1").get(id);
  }

  private assertSupplier(id: number): void {
    if (!this.db.prepare("SELECT 1 FROM suppliers WHERE id = ?").get(id)) throw new NotFoundError("Fornecedor", id);
  }

  private ensureUniqueName(name: string): void {
    const exists = this.db.prepare("SELECT 1 FROM ingredients WHERE name = ?").get(name);
    if (exists) throw new AppError(`Já existe um insumo chamado "${name}"`, 409);
  }
}
