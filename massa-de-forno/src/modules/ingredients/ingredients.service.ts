import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { cents } from "../../shared/validation.js";

// ---------------------------------------------------------------------------
// Tipos e validações
// ---------------------------------------------------------------------------
export const UNITS = ["kg", "g", "l", "ml", "un"] as const;

export const createIngredientSchema = z.object({
  name: z.string().trim().min(1),
  unit: z.enum(UNITS),
  stockQuantity: z.number().nonnegative().default(0),
  minStock: z.number().nonnegative().default(0),
  costPerUnitCents: cents.default(0),
});

export const updateIngredientSchema = z.object({
  name: z.string().trim().min(1).optional(),
  unit: z.enum(UNITS).optional(),
  minStock: z.number().nonnegative().optional(),
  costPerUnitCents: cents.optional(),
  active: z.boolean().optional(),
});

/**
 * Movimentação manual de estoque:
 * - entrada: compra/recebimento (soma ao estoque)
 * - saida:   perda, quebra, vencimento (subtrai do estoque)
 * - ajuste:  inventário — informa a quantidade CONTADA e o sistema calcula a diferença
 * O tipo "consumo" é exclusivo do sistema (baixa automática pelos pedidos).
 */
export const movementSchema = z.object({
  type: z.enum(["entrada", "saida", "ajuste"]),
  quantity: z.number().nonnegative(),
  reason: z.string().trim().optional(),
  // Na entrada, permite atualizar o custo unitário com o preço da última compra.
  costPerUnitCents: cents.optional(),
});

export type CreateIngredientInput = z.input<typeof createIngredientSchema>;
export type MovementInput = z.input<typeof movementSchema>;

export interface Ingredient {
  id: number;
  name: string;
  unit: (typeof UNITS)[number];
  stockQuantity: number;
  minStock: number;
  costPerUnitCents: number;
  active: boolean;
  lowStock: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IngredientMovement {
  id: number;
  ingredientId: number;
  type: "entrada" | "saida" | "ajuste" | "consumo";
  quantity: number;
  reason: string | null;
  orderId: number | null;
  createdAt: string;
}

type Row = Record<string, any>;

function toIngredient(r: Row): Ingredient {
  return {
    id: r.id,
    name: r.name,
    unit: r.unit,
    stockQuantity: r.stock_quantity,
    minStock: r.min_stock,
    costPerUnitCents: r.cost_per_unit_cents,
    active: r.active === 1,
    lowStock: r.stock_quantity <= r.min_stock,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toMovement(r: Row): IngredientMovement {
  return {
    id: r.id,
    ingredientId: r.ingredient_id,
    type: r.type,
    quantity: r.quantity,
    reason: r.reason,
    orderId: r.order_id,
    createdAt: r.created_at,
  };
}

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------
export class IngredientsService {
  constructor(private readonly db: Database) {}

  list(filters: { lowStock?: boolean; includeInactive?: boolean } = {}): Ingredient[] {
    const where: string[] = [];
    if (!filters.includeInactive) where.push("active = 1");
    if (filters.lowStock) where.push("stock_quantity <= min_stock");
    const sql = `SELECT * FROM ingredients ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY name`;
    return (this.db.prepare(sql).all() as Row[]).map(toIngredient);
  }

  get(id: number): Ingredient {
    const row = this.db.prepare("SELECT * FROM ingredients WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Insumo", id);
    return toIngredient(row);
  }

  create(input: CreateIngredientInput): Ingredient {
    const data = createIngredientSchema.parse(input);
    this.ensureUniqueName(data.name);
    const now = nowIso();
    return transaction(this.db, () => {
      // O insumo nasce com estoque 0; o estoque inicial entra como movimentação,
      // para que o histórico sempre explique o saldo atual.
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO ingredients (name, unit, stock_quantity, min_stock, cost_per_unit_cents, created_at, updated_at)
           VALUES (?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(data.name, data.unit, data.minStock, data.costPerUnitCents, now, now);
      const id = Number(lastInsertRowid);
      if (data.stockQuantity > 0) {
        this.insertMovement(id, "entrada", data.stockQuantity, "Estoque inicial", null);
      }
      return this.get(id);
    });
  }

  update(id: number, input: z.input<typeof updateIngredientSchema>): Ingredient {
    const data = updateIngredientSchema.parse(input);
    const current = this.get(id);
    if (data.name && data.name !== current.name) this.ensureUniqueName(data.name);
    this.db
      .prepare(
        `UPDATE ingredients SET name = ?, unit = ?, min_stock = ?, cost_per_unit_cents = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        data.name ?? current.name,
        data.unit ?? current.unit,
        data.minStock ?? current.minStock,
        data.costPerUnitCents ?? current.costPerUnitCents,
        (data.active ?? current.active) ? 1 : 0,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /** Registra uma movimentação manual e atualiza o saldo do insumo. */
  addMovement(id: number, input: MovementInput): { ingredient: Ingredient; movement: IngredientMovement } {
    const data = movementSchema.parse(input);
    return transaction(this.db, () => {
      const ingredient = this.get(id);
      let delta: number;
      switch (data.type) {
        case "entrada":
          if (data.quantity <= 0) throw new AppError("A quantidade da entrada deve ser maior que zero");
          delta = data.quantity;
          break;
        case "saida":
          if (data.quantity <= 0) throw new AppError("A quantidade da saída deve ser maior que zero");
          if (data.quantity > ingredient.stockQuantity) {
            throw new AppError(
              `Estoque insuficiente de ${ingredient.name}: disponível ${ingredient.stockQuantity} ${ingredient.unit}`,
            );
          }
          delta = -data.quantity;
          break;
        case "ajuste":
          delta = data.quantity - ingredient.stockQuantity;
          break;
      }
      const movementId = this.insertMovement(id, data.type, delta, data.reason ?? null, null);
      if (data.type === "entrada" && data.costPerUnitCents !== undefined) {
        this.db
          .prepare("UPDATE ingredients SET cost_per_unit_cents = ? WHERE id = ?")
          .run(data.costPerUnitCents, id);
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
   * Baixa automática de estoque feita pelos pedidos (tipo "consumo").
   * Não bloqueia por falta de estoque: o prato já foi vendido. O saldo pode
   * ficar negativo, o que sinaliza que o estoque físico precisa de ajuste.
   */
  consume(ingredientId: number, quantity: number, orderId: number): void {
    this.insertMovement(ingredientId, "consumo", -quantity, `Pedido #${orderId}`, orderId);
  }

  private insertMovement(
    ingredientId: number,
    type: IngredientMovement["type"],
    delta: number,
    reason: string | null,
    orderId: number | null,
  ): number {
    const now = nowIso();
    this.db
      .prepare("UPDATE ingredients SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?")
      .run(delta, now, ingredientId);
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO ingredient_movements (ingredient_id, type, quantity, reason, order_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(ingredientId, type, delta, reason, orderId, now);
    return Number(lastInsertRowid);
  }

  private getMovement(id: number): IngredientMovement {
    return toMovement(this.db.prepare("SELECT * FROM ingredient_movements WHERE id = ?").get(id) as Row);
  }

  private ensureUniqueName(name: string): void {
    const exists = this.db.prepare("SELECT 1 FROM ingredients WHERE name = ?").get(name);
    if (exists) throw new AppError(`Já existe um insumo chamado "${name}"`, 409);
  }
}
