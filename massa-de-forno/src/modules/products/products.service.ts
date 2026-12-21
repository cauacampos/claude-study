import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { cents } from "../../shared/validation.js";

// ---------------------------------------------------------------------------
// Tipos e validações
// ---------------------------------------------------------------------------
const recipeItemSchema = z.object({
  ingredientId: z.number().int().positive(),
  quantity: z.number().positive(), // na unidade do insumo (ex.: 0.2 kg)
});

export const createProductSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().optional(),
  category: z.string().trim().min(1), // ex.: "massas", "pizzas", "bebidas", "sobremesas"
  priceCents: cents,
  recipe: z.array(recipeItemSchema).default([]),
});

export const updateProductSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().nullable().optional(),
  category: z.string().trim().min(1).optional(),
  priceCents: cents.optional(),
  active: z.boolean().optional(),
});

export const setRecipeSchema = z.object({ recipe: z.array(recipeItemSchema) });

export type CreateProductInput = z.input<typeof createProductSchema>;

export interface RecipeItem {
  ingredientId: number;
  ingredientName: string;
  unit: string;
  quantity: number;
  costCents: number; // custo desta linha da ficha técnica
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  category: string;
  priceCents: number;
  active: boolean;
  recipe: RecipeItem[];
  /** Custo estimado dos insumos (CMV) e margem bruta sobre o preço de venda. */
  costCents: number;
  marginPercent: number | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, any>;

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------
export class ProductsService {
  constructor(private readonly db: Database) {}

  list(filters: { category?: string; includeInactive?: boolean } = {}): Product[] {
    const where: string[] = [];
    const params: string[] = [];
    if (!filters.includeInactive) where.push("active = 1");
    if (filters.category) {
      where.push("category = ?");
      params.push(filters.category);
    }
    const rows = this.db
      .prepare(`SELECT * FROM products ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY category, name`)
      .all(...params) as Row[];
    return rows.map((r) => this.toProduct(r));
  }

  get(id: number): Product {
    const row = this.db.prepare("SELECT * FROM products WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Produto", id);
    return this.toProduct(row);
  }

  create(input: CreateProductInput): Product {
    const data = createProductSchema.parse(input);
    this.ensureUniqueName(data.name);
    return transaction(this.db, () => {
      const now = nowIso();
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO products (name, description, category, price_cents, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(data.name, data.description ?? null, data.category, data.priceCents, now, now);
      const id = Number(lastInsertRowid);
      this.writeRecipe(id, data.recipe);
      return this.get(id);
    });
  }

  update(id: number, input: z.input<typeof updateProductSchema>): Product {
    const data = updateProductSchema.parse(input);
    const current = this.get(id);
    if (data.name && data.name !== current.name) this.ensureUniqueName(data.name);
    this.db
      .prepare(
        `UPDATE products SET name = ?, description = ?, category = ?, price_cents = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        data.name ?? current.name,
        data.description === undefined ? current.description : data.description,
        data.category ?? current.category,
        data.priceCents ?? current.priceCents,
        (data.active ?? current.active) ? 1 : 0,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /** Substitui a ficha técnica inteira do produto. */
  setRecipe(id: number, input: z.input<typeof setRecipeSchema>): Product {
    const { recipe } = setRecipeSchema.parse(input);
    this.get(id);
    return transaction(this.db, () => {
      this.db.prepare("DELETE FROM product_ingredients WHERE product_id = ?").run(id);
      this.writeRecipe(id, recipe);
      return this.get(id);
    });
  }

  /** Ficha técnica "crua", usada pelos pedidos para baixar o estoque. */
  getRecipe(productId: number): { ingredientId: number; quantity: number }[] {
    return (
      this.db
        .prepare("SELECT ingredient_id, quantity FROM product_ingredients WHERE product_id = ?")
        .all(productId) as Row[]
    ).map((r) => ({ ingredientId: r.ingredient_id, quantity: r.quantity }));
  }

  private writeRecipe(productId: number, recipe: z.infer<typeof recipeItemSchema>[]): void {
    const seen = new Set<number>();
    const insert = this.db.prepare(
      "INSERT INTO product_ingredients (product_id, ingredient_id, quantity) VALUES (?, ?, ?)",
    );
    for (const item of recipe) {
      if (seen.has(item.ingredientId)) {
        throw new AppError(`Insumo ${item.ingredientId} repetido na ficha técnica`);
      }
      seen.add(item.ingredientId);
      const exists = this.db.prepare("SELECT 1 FROM ingredients WHERE id = ?").get(item.ingredientId);
      if (!exists) throw new NotFoundError("Insumo", item.ingredientId);
      insert.run(productId, item.ingredientId, item.quantity);
    }
  }

  private toProduct(r: Row): Product {
    const recipe = (
      this.db
        .prepare(
          `SELECT pi.ingredient_id, pi.quantity, i.name, i.unit, i.cost_per_unit_cents
           FROM product_ingredients pi JOIN ingredients i ON i.id = pi.ingredient_id
           WHERE pi.product_id = ? ORDER BY i.name`,
        )
        .all(r.id) as Row[]
    ).map(
      (x): RecipeItem => ({
        ingredientId: x.ingredient_id,
        ingredientName: x.name,
        unit: x.unit,
        quantity: x.quantity,
        costCents: Math.round(x.quantity * x.cost_per_unit_cents),
      }),
    );
    const costCents = recipe.reduce((sum, item) => sum + item.costCents, 0);
    const marginPercent =
      r.price_cents > 0 ? Math.round(((r.price_cents - costCents) / r.price_cents) * 1000) / 10 : null;
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      priceCents: r.price_cents,
      active: r.active === 1,
      recipe,
      costCents,
      marginPercent,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private ensureUniqueName(name: string): void {
    const exists = this.db.prepare("SELECT 1 FROM products WHERE name = ?").get(name);
    if (exists) throw new AppError(`Já existe um produto chamado "${name}"`, 409);
  }
}
