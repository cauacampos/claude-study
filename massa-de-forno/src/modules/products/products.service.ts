import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { cents } from "../../shared/validation.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuthUser } from "../../shared/auth.js";

// ---------------------------------------------------------------------------
// Tipos e validações
// ---------------------------------------------------------------------------
const recipeItemSchema = z.object({
  ingredientId: z.number().int().positive(),
  quantity: z.number().positive(), // na unidade do insumo (ex.: 0.2 kg)
});

/**
 * Grupo de escolha de um combo. Ex.: { name: "Bebida", chooseQuantity: 1,
 * options: [{ productId: refri }, { productId: suco, extraPriceCents: 300 }] }
 */
const comboGroupSchema = z.object({
  name: z.string().trim().min(1),
  chooseQuantity: z.number().int().positive().default(1),
  options: z
    .array(z.object({ productId: z.number().int().positive(), extraPriceCents: cents.default(0) }))
    .min(1, "O grupo precisa de ao menos uma opção"),
});

export const createProductSchema = z
  .object({
    name: z.string().trim().min(1),
    description: z.string().trim().optional(),
    category: z.string().trim().min(1), // ex.: "massas", "bebidas", "combos"
    kind: z.enum(["simples", "combo"]).default("simples"),
    sector: z.string().trim().toLowerCase().min(1).default("cozinha"), // onde é preparado
    priceCents: cents,
    recipe: z.array(recipeItemSchema).default([]),
    comboGroups: z.array(comboGroupSchema).default([]),
  })
  .superRefine((p, ctx) => {
    if (p.kind === "combo" && p.comboGroups.length === 0) {
      ctx.addIssue({ code: "custom", path: ["comboGroups"], message: "Combo precisa de ao menos um grupo de escolha" });
    }
    if (p.kind === "combo" && p.recipe.length) {
      ctx.addIssue({ code: "custom", path: ["recipe"], message: "Combo não tem ficha técnica: o estoque sai pelos produtos escolhidos" });
    }
    if (p.kind === "simples" && p.comboGroups.length) {
      ctx.addIssue({ code: "custom", path: ["comboGroups"], message: "Só combos têm grupos de escolha" });
    }
  });

export const updateProductSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().nullable().optional(),
  category: z.string().trim().min(1).optional(),
  sector: z.string().trim().toLowerCase().min(1).optional(),
  priceCents: cents.optional(),
  active: z.boolean().optional(),
});

export const setRecipeSchema = z.object({ recipe: z.array(recipeItemSchema) });
export const setComboGroupsSchema = z.object({ comboGroups: z.array(comboGroupSchema).min(1) });

export type CreateProductInput = z.input<typeof createProductSchema>;

export interface RecipeItem {
  ingredientId: number;
  ingredientName: string;
  unit: string;
  quantity: number;
  costCents: number; // custo desta linha da ficha técnica
}

export interface ComboOption {
  productId: number;
  productName: string;
  extraPriceCents: number;
}

export interface ComboGroup {
  id: number;
  name: string;
  chooseQuantity: number;
  options: ComboOption[];
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  category: string;
  kind: "simples" | "combo";
  sector: string;
  priceCents: number;
  active: boolean;
  recipe: RecipeItem[];
  comboGroups: ComboGroup[];
  /**
   * Custo estimado dos insumos (CMV) e margem bruta sobre o preço de venda.
   * No combo, o custo considera a opção mais cara de cada grupo (pior caso).
   */
  costCents: number;
  marginPercent: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Cardápio aberto ao público (sem login): só o que o cliente precisa ver.
 * Nada de ficha técnica, custo, margem ou setor da cozinha.
 */
export interface PublicMenuItem {
  id: number;
  name: string;
  description: string | null;
  category: string;
  kind: "simples" | "combo";
  priceCents: number;
  /** Ids servem para o cliente montar o combo no pedido pelo QR code. */
  comboGroups: {
    id: number;
    name: string;
    chooseQuantity: number;
    options: { productId: number; name: string; extraPriceCents: number }[];
  }[];
}

type Row = Record<string, any>;

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------
export class ProductsService {
  private readonly audit: AuditService;

  constructor(
    private readonly db: Database,
    opts: { audit?: AuditService } = {},
  ) {
    this.audit = opts.audit ?? new AuditService(db);
  }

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

  /**
   * Produtos ativos para o cardápio público; no combo, só as opções ainda à venda. Combo com
   * grupo sem nenhuma opção à venda fica de fora (o pedido seria recusado). Uma opção basta,
   * mesmo em grupo de "escolha 2": a mesma opção pode ser repetida.
   */
  publicMenu(): PublicMenuItem[] {
    const products = this.list();
    const active = new Set(products.map((p) => p.id));
    const orderable = (p: Product) =>
      p.comboGroups.every((g) => g.options.some((o) => active.has(o.productId)));
    return products.filter(orderable).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      category: p.category,
      kind: p.kind,
      priceCents: p.priceCents,
      comboGroups: p.comboGroups.map((g) => ({
        id: g.id,
        name: g.name,
        chooseQuantity: g.chooseQuantity,
        options: g.options
          .filter((o) => active.has(o.productId))
          .map((o) => ({ productId: o.productId, name: o.productName, extraPriceCents: o.extraPriceCents })),
      })),
    }));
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
          `INSERT INTO products (name, description, category, kind, sector, price_cents, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(data.name, data.description ?? null, data.category, data.kind, data.sector, data.priceCents, now, now);
      const id = Number(lastInsertRowid);
      this.writeRecipe(id, data.recipe);
      this.writeComboGroups(id, data.comboGroups);
      return this.get(id);
    });
  }

  /** Mudança de preço entra na trilha (preço antes e depois, quem e quando). */
  update(id: number, input: z.input<typeof updateProductSchema>, actor?: AuthUser): Product {
    const data = updateProductSchema.parse(input);
    const current = this.get(id);
    if (data.name && data.name !== current.name) this.ensureUniqueName(data.name);
    return transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE products SET name = ?, description = ?, category = ?, sector = ?, price_cents = ?, active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.name ?? current.name,
          data.description === undefined ? current.description : data.description,
          data.category ?? current.category,
          data.sector ?? current.sector,
          data.priceCents ?? current.priceCents,
          (data.active ?? current.active) ? 1 : 0,
          nowIso(),
          id,
        );
      if (data.priceCents !== undefined && data.priceCents !== current.priceCents) {
        this.audit.record({
          userId: actor?.id,
          action: "produto.preco",
          entity: "produto",
          entityId: id,
          details: { fromCents: current.priceCents, toCents: data.priceCents },
        });
      }
      return this.get(id);
    });
  }

  /**
   * Substitui a ficha técnica inteira do produto. Entra na trilha com o custo estimado antes e
   * depois e quantos insumos a ficha tinha/tem.
   */
  setRecipe(id: number, input: z.input<typeof setRecipeSchema>, actor?: AuthUser): Product {
    const { recipe } = setRecipeSchema.parse(input);
    const before = this.get(id);
    if (before.kind === "combo") throw new AppError("Combo não tem ficha técnica");
    return transaction(this.db, () => {
      this.db.prepare("DELETE FROM product_ingredients WHERE product_id = ?").run(id);
      this.writeRecipe(id, recipe);
      const after = this.get(id);
      this.audit.record({
        userId: actor?.id,
        action: "produto.receita",
        entity: "produto",
        entityId: id,
        details: {
          costFromCents: before.costCents,
          costToCents: after.costCents,
          itemsFrom: before.recipe.length,
          itemsTo: after.recipe.length,
        },
      });
      return after;
    });
  }

  /** Substitui os grupos de escolha de um combo. Pedidos antigos não mudam. */
  setComboGroups(id: number, input: z.input<typeof setComboGroupsSchema>): Product {
    const { comboGroups } = setComboGroupsSchema.parse(input);
    if (this.get(id).kind !== "combo") throw new AppError("Só combos têm grupos de escolha");
    return transaction(this.db, () => {
      // Grupos antigos ficam se algum pedido os referencia; só saem do cardápio.
      const old = this.db.prepare("SELECT id FROM combo_groups WHERE combo_id = ? AND position >= 0").all(id) as Row[];
      for (const g of old) {
        const used = this.db.prepare("SELECT 1 FROM order_items WHERE combo_group_id = ? LIMIT 1").get(g.id);
        if (used) this.db.prepare("UPDATE combo_groups SET position = -1 WHERE id = ?").run(g.id);
        else this.db.prepare("DELETE FROM combo_groups WHERE id = ?").run(g.id);
      }
      this.writeComboGroups(id, comboGroups);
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

  private writeComboGroups(comboId: number, groups: z.infer<typeof comboGroupSchema>[]): void {
    groups.forEach((g, position) => {
      const { lastInsertRowid } = this.db
        .prepare("INSERT INTO combo_groups (combo_id, name, choose_quantity, position) VALUES (?, ?, ?, ?)")
        .run(comboId, g.name, g.chooseQuantity, position);
      const seen = new Set<number>();
      for (const opt of g.options) {
        if (seen.has(opt.productId)) throw new AppError(`Produto ${opt.productId} repetido no grupo "${g.name}"`);
        seen.add(opt.productId);
        const product = this.db.prepare("SELECT kind FROM products WHERE id = ?").get(opt.productId) as Row | undefined;
        if (!product) throw new NotFoundError("Produto", opt.productId);
        if (product.kind === "combo") throw new AppError("Um combo não pode ter outro combo como opção");
        this.db
          .prepare("INSERT INTO combo_options (group_id, product_id, extra_price_cents) VALUES (?, ?, ?)")
          .run(Number(lastInsertRowid), opt.productId, opt.extraPriceCents);
      }
    });
  }

  private recipeOf(productId: number): RecipeItem[] {
    return (
      this.db
        .prepare(
          `SELECT pi.ingredient_id, pi.quantity, i.name, i.unit, i.cost_per_unit_cents
           FROM product_ingredients pi JOIN ingredients i ON i.id = pi.ingredient_id
           WHERE pi.product_id = ? ORDER BY i.name`,
        )
        .all(productId) as Row[]
    ).map(
      (x): RecipeItem => ({
        ingredientId: x.ingredient_id,
        ingredientName: x.name,
        unit: x.unit,
        quantity: x.quantity,
        costCents: Math.round(x.quantity * x.cost_per_unit_cents),
      }),
    );
  }

  private comboGroupsOf(comboId: number): ComboGroup[] {
    const groups = this.db
      .prepare("SELECT * FROM combo_groups WHERE combo_id = ? AND position >= 0 ORDER BY position")
      .all(comboId) as Row[];
    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      chooseQuantity: g.choose_quantity,
      options: (
        this.db
          .prepare(
            `SELECT co.product_id, co.extra_price_cents, p.name FROM combo_options co
             JOIN products p ON p.id = co.product_id WHERE co.group_id = ? ORDER BY p.name`,
          )
          .all(g.id) as Row[]
      ).map((o) => ({ productId: o.product_id, productName: o.name, extraPriceCents: o.extra_price_cents })),
    }));
  }

  private toProduct(r: Row): Product {
    const recipe = this.recipeOf(r.id);
    const comboGroups = r.kind === "combo" ? this.comboGroupsOf(r.id) : [];
    let costCents = recipe.reduce((sum, item) => sum + item.costCents, 0);
    if (r.kind === "combo") {
      for (const g of comboGroups) {
        const costs = g.options.map((o) => this.recipeOf(o.productId).reduce((s, i) => s + i.costCents, 0));
        costCents += Math.max(0, ...costs) * g.chooseQuantity;
      }
    }
    const marginPercent =
      r.price_cents > 0 ? Math.round(((r.price_cents - costCents) / r.price_cents) * 1000) / 10 : null;
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      kind: r.kind,
      sector: r.sector,
      priceCents: r.price_cents,
      active: r.active === 1,
      recipe,
      comboGroups,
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
