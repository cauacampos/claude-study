import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.js";
import { addDays, nowIso, today } from "../../shared/dates.js";
import { cents, dateOnly } from "../../shared/validation.js";
import { type IngredientsService, roundQty } from "../ingredients/ingredients.service.js";
import type { SuppliersService } from "../suppliers/suppliers.service.js";
import type { PayablesService } from "../payables/payables.service.js";

// ---------------------------------------------------------------------------
// Validações
// ---------------------------------------------------------------------------
export const PURCHASE_STATUSES = ["rascunho", "enviado", "recebido", "cancelado"] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

export const purchaseItemSchema = z.object({
  ingredientId: z.number().int().positive(),
  quantity: z.number().positive(),
  /** Unidade da compra (kg, g, caixa, fardo...). Padrão: unidade de compra do insumo. */
  unit: z.string().trim().toLowerCase().min(1).optional(),
  /** Preço por unidade da compra. Padrão: custo atual do insumo convertido. */
  unitPriceCents: cents.optional(),
});

export const createPurchaseSchema = z.object({
  supplierId: z.number().int().positive(),
  expectedDate: dateOnly.optional(),
  notes: z.string().trim().optional(),
  items: z.array(purchaseItemSchema).min(1, "O pedido de compra precisa de ao menos um item"),
});

export const updatePurchaseSchema = z.object({
  expectedDate: dateOnly.optional(),
  notes: z.string().trim().optional(),
  /** Substitui todos os itens. */
  items: z.array(purchaseItemSchema).min(1).optional(),
});

/**
 * Recebimento. Sem `items`, tudo chega como foi pedido. Com `items`, os itens
 * informados usam a quantidade/preço conferidos (0 = não veio) e os demais
 * chegam como pedidos.
 */
export const receivePurchaseSchema = z.object({
  invoiceNumber: z.string().trim().optional(),
  /** Vencimento da conta a pagar. Padrão: hoje + prazo de pagamento do fornecedor. */
  dueDate: dateOnly.optional(),
  items: z
    .array(
      z.object({
        itemId: z.number().int().positive(),
        quantity: z.number().nonnegative(),
        unitPriceCents: cents.optional(),
        expiresAt: dateOnly.optional(),
        batchCode: z.string().trim().optional(),
      }),
    )
    .default([]),
});

export const cancelPurchaseSchema = z.object({ reason: z.string().trim().min(1, "Informe o motivo") });

export const purchaseFiltersSchema = z.object({
  status: z.enum(PURCHASE_STATUSES).optional(),
  supplierId: z.coerce.number().int().positive().optional(),
});

// ---------------------------------------------------------------------------
// Tipos de saída
// ---------------------------------------------------------------------------
export interface PurchaseItem {
  id: number;
  ingredientId: number;
  ingredientName: string;
  stockUnit: string;
  quantity: number;
  unit: string;
  /** Quanto 1 unidade da compra vale no estoque. */
  factor: number;
  /** Quantidade na unidade de estoque. */
  stockQuantity: number;
  unitPriceCents: number;
  totalCents: number;
  receivedQuantity: number | null;
  receivedPriceCents: number | null;
  receivedTotalCents: number | null;
  expiresAt: string | null;
  batchCode: string | null;
}

export interface PurchaseOrder {
  id: number;
  supplierId: number;
  supplierName: string;
  status: PurchaseStatus;
  expectedDate: string | null;
  invoiceNumber: string | null;
  notes: string | null;
  payableId: number | null;
  cancelReason: string | null;
  items: PurchaseItem[];
  totalCents: number;
  receivedTotalCents: number | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  receivedAt: string | null;
  canceledAt: string | null;
}

export interface ShoppingListItem {
  ingredientId: number;
  ingredientName: string;
  stockUnit: string;
  stockQuantity: number;
  minStock: number;
  /** Até onde repor: estoque ideal, ou o dobro do mínimo se não houver. */
  targetStock: number;
  /** Já pedido em compras em rascunho ou enviadas (unidade de estoque). */
  incomingQuantity: number;
  neededQuantity: number;
  /** Sugestão na unidade de compra, arredondada para cima. */
  suggestedQuantity: number;
  purchaseUnit: string;
  estimatedCostCents: number;
}

export interface ShoppingListGroup {
  supplierId: number | null;
  supplierName: string | null;
  items: ShoppingListItem[];
  estimatedTotalCents: number;
}

export interface ShoppingList {
  generatedAt: string;
  groups: ShoppingListGroup[];
  estimatedTotalCents: number;
}

type Row = Record<string, any>;

interface Deps {
  ingredients: IngredientsService;
  suppliers: SuppliersService;
  payables: PayablesService;
}

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------
export class PurchasesService {
  constructor(
    private readonly db: Database,
    private readonly deps: Deps,
  ) {}

  list(input: z.input<typeof purchaseFiltersSchema> = {}): PurchaseOrder[] {
    const f = purchaseFiltersSchema.parse(input);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (f.status) {
      where.push("status = ?");
      params.push(f.status);
    }
    if (f.supplierId) {
      where.push("supplier_id = ?");
      params.push(f.supplierId);
    }
    const ids = this.db
      .prepare(`SELECT id FROM purchase_orders ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC`)
      .all(...params) as Row[];
    return ids.map((r) => this.get(r.id));
  }

  get(id: number): PurchaseOrder {
    const po = this.db
      .prepare(
        `SELECT po.*, s.name AS supplier_name FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
      )
      .get(id) as Row | undefined;
    if (!po) throw new NotFoundError("Pedido de compra", id);
    const items = (
      this.db
        .prepare(
          `SELECT it.*, i.name AS ingredient_name, i.unit AS stock_unit FROM purchase_order_items it
           JOIN ingredients i ON i.id = it.ingredient_id WHERE it.purchase_order_id = ? ORDER BY it.id`,
        )
        .all(id) as Row[]
    ).map(toItem);
    const received = po.status === "recebido";
    return {
      id: po.id,
      supplierId: po.supplier_id,
      supplierName: po.supplier_name,
      status: po.status,
      expectedDate: po.expected_date,
      invoiceNumber: po.invoice_number,
      notes: po.notes,
      payableId: po.payable_id,
      cancelReason: po.cancel_reason,
      items,
      totalCents: items.reduce((s, i) => s + i.totalCents, 0),
      receivedTotalCents: received ? items.reduce((s, i) => s + (i.receivedTotalCents ?? 0), 0) : null,
      createdBy: po.created_by,
      createdAt: po.created_at,
      updatedAt: po.updated_at,
      sentAt: po.sent_at,
      receivedAt: po.received_at,
      canceledAt: po.canceled_at,
    };
  }

  create(input: z.input<typeof createPurchaseSchema>, userId: number | null = null): PurchaseOrder {
    const d = createPurchaseSchema.parse(input);
    const supplier = this.deps.suppliers.get(d.supplierId);
    if (!supplier.active) throw new ConflictError(`Fornecedor "${supplier.name}" está inativo`);
    return transaction(this.db, () => {
      const now = nowIso();
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO purchase_orders (supplier_id, expected_date, notes, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(d.supplierId, d.expectedDate ?? null, d.notes ?? null, userId, now, now);
      const id = Number(lastInsertRowid);
      this.insertItems(id, d.items);
      return this.get(id);
    });
  }

  update(id: number, input: z.input<typeof updatePurchaseSchema>): PurchaseOrder {
    const d = updatePurchaseSchema.parse(input);
    const po = this.get(id);
    if (po.status !== "rascunho") {
      // depois de enviado ao fornecedor, só a previsão e a observação mudam
      if (d.items) throw new ConflictError(`Pedido de compra ${id} já foi "${po.status}": itens não podem mudar`);
      if (po.status !== "enviado") throw new ConflictError(`Pedido de compra ${id} está "${po.status}"`);
    }
    return transaction(this.db, () => {
      this.db
        .prepare("UPDATE purchase_orders SET expected_date = ?, notes = ?, updated_at = ? WHERE id = ?")
        .run(d.expectedDate ?? po.expectedDate, d.notes ?? po.notes, nowIso(), id);
      if (d.items) {
        this.db.prepare("DELETE FROM purchase_order_items WHERE purchase_order_id = ?").run(id);
        this.insertItems(id, d.items);
      }
      return this.get(id);
    });
  }

  /** Marca como enviado ao fornecedor. A previsão padrão é hoje + prazo de entrega do fornecedor. */
  send(id: number): PurchaseOrder {
    const po = this.get(id);
    if (po.status !== "rascunho") throw new ConflictError(`Pedido de compra ${id} está "${po.status}"`);
    const lead = this.deps.suppliers.get(po.supplierId).leadTimeDays;
    const now = nowIso();
    this.db
      .prepare("UPDATE purchase_orders SET status = 'enviado', sent_at = ?, expected_date = ?, updated_at = ? WHERE id = ?")
      .run(now, po.expectedDate ?? addDays(today(), lead), now, id);
    return this.get(id);
  }

  /**
   * Recebe a mercadoria: dá entrada no estoque (um lote por item, com validade),
   * atualiza o custo dos insumos e gera a conta a pagar do fornecedor.
   */
  receive(
    id: number,
    input: z.input<typeof receivePurchaseSchema> = {},
    opts: { canChangePrices?: boolean } = {},
  ): PurchaseOrder {
    const d = receivePurchaseSchema.parse(input);
    // A cozinha confere quantidade, validade e lote; preço e vencimento (que viram
    // conta a pagar e custo do insumo) só dono/gerente altera.
    if (opts.canChangePrices === false && (d.dueDate || d.items.some((i) => i.unitPriceCents !== undefined))) {
      throw new ForbiddenError("Só dono ou gerente pode alterar preço ou vencimento no recebimento");
    }
    return transaction(this.db, () => {
      const po = this.get(id);
      if (po.status !== "rascunho" && po.status !== "enviado") {
        throw new ConflictError(`Pedido de compra ${id} está "${po.status}"`);
      }
      const checked = new Map(d.items.map((i) => [i.itemId, i]));
      for (const itemId of checked.keys()) {
        if (!po.items.some((i) => i.id === itemId)) {
          throw new AppError(`Item ${itemId} não pertence ao pedido de compra ${id}`);
        }
      }
      const updateItem = this.db.prepare(
        `UPDATE purchase_order_items SET received_quantity = ?, received_price_cents = ?, expires_at = ?, batch_code = ?
         WHERE id = ?`,
      );
      let total = 0;
      let anyReceived = false;
      for (const item of po.items) {
        const c = checked.get(item.id);
        const quantity = c?.quantity ?? item.quantity;
        const price = c?.unitPriceCents ?? item.unitPriceCents;
        updateItem.run(quantity, price, c?.expiresAt ?? null, c?.batchCode ?? null, item.id);
        if (quantity <= 0) continue;
        anyReceived = true;
        total += Math.round(quantity * price);
        this.deps.ingredients.receive(item.ingredientId, {
          quantity: roundQty(quantity * item.factor),
          unitCostCents: Math.round(price / item.factor),
          expiresAt: c?.expiresAt ?? null,
          batchCode: c?.batchCode ?? null,
          purchaseOrderId: id,
          reason: `Compra #${id} (${po.supplierName})`,
          // bonificação (preço 0) não zera o custo do insumo
          updateCost: price > 0,
        });
      }
      if (!anyReceived) throw new AppError("Nada foi recebido. Se a mercadoria não veio, cancele o pedido de compra");

      let payableId: number | null = null;
      if (total > 0) {
        const supplier = this.deps.suppliers.get(po.supplierId);
        const invoice = d.invoiceNumber ? ` - NF ${d.invoiceNumber}` : "";
        payableId = this.deps.payables.create(
          {
            description: `Compra #${id} - ${supplier.name}${invoice}`,
            supplierId: supplier.id,
            category: "fornecedor",
            amountCents: total,
            dueDate: d.dueDate ?? addDays(today(), supplier.paymentTermDays),
          },
          { purchaseOrderId: id },
        ).id;
      }
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE purchase_orders SET status = 'recebido', invoice_number = ?, payable_id = ?, received_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(d.invoiceNumber ?? null, payableId, now, now, id);
      return this.get(id);
    });
  }

  cancel(id: number, input: z.input<typeof cancelPurchaseSchema>): PurchaseOrder {
    const d = cancelPurchaseSchema.parse(input);
    const po = this.get(id);
    if (po.status === "recebido") {
      throw new ConflictError("Pedido de compra já recebido não pode ser cancelado: devolva com saída de estoque");
    }
    if (po.status === "cancelado") throw new ConflictError(`Pedido de compra ${id} já está cancelado`);
    const now = nowIso();
    this.db
      .prepare(
        "UPDATE purchase_orders SET status = 'cancelado', cancel_reason = ?, canceled_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(d.reason, now, now, id);
    return this.get(id);
  }

  /** Texto do pedido para mandar ao fornecedor (WhatsApp, e-mail). */
  message(id: number): string {
    const po = this.get(id);
    const lines = [`Pedido de compra #${po.id} - Massa de Forno`, `Fornecedor: ${po.supplierName}`];
    if (po.expectedDate) lines.push(`Entrega: ${po.expectedDate.split("-").reverse().join("/")}`);
    lines.push("");
    for (const i of po.items) lines.push(`- ${formatQty(i.quantity)} ${i.unit} de ${i.ingredientName}`);
    if (po.notes) lines.push("", `Obs.: ${po.notes}`);
    return lines.join("\n") + "\n";
  }

  // -------------------------------------------------------------------------
  // Lista de compras automática
  // -------------------------------------------------------------------------

  /**
   * Insumos que chegaram ao ponto de pedido (estoque + o que já está a caminho
   * <= estoque mínimo), com a quantidade para voltar ao estoque ideal,
   * agrupados pelo fornecedor preferido.
   */
  shoppingList(): ShoppingList {
    const incoming = new Map<number, number>();
    for (const r of this.db
      .prepare(
        `SELECT it.ingredient_id, SUM(it.quantity * it.factor) AS q FROM purchase_order_items it
         JOIN purchase_orders po ON po.id = it.purchase_order_id
         WHERE po.status IN ('rascunho','enviado') GROUP BY it.ingredient_id`,
      )
      .all() as Row[]) {
      incoming.set(r.ingredient_id, r.q);
    }

    const groups = new Map<number | null, ShoppingListGroup>();
    for (const ing of this.deps.ingredients.list()) {
      if (ing.minStock <= 0 && ing.maxStock === null) continue;
      const coming = roundQty(incoming.get(ing.id) ?? 0);
      const available = roundQty(ing.stockQuantity + coming);
      if (available > ing.minStock) continue;
      const target = ing.maxStock ?? ing.minStock * 2;
      const needed = roundQty(target - available);
      if (needed <= 0) continue;
      const purchaseUnit = ing.purchaseUnit ?? ing.unit;
      const factor = this.deps.ingredients.unitFactor(ing.id, purchaseUnit);
      const suggested = Math.ceil(roundQty(needed / factor));
      const item: ShoppingListItem = {
        ingredientId: ing.id,
        ingredientName: ing.name,
        stockUnit: ing.unit,
        stockQuantity: ing.stockQuantity,
        minStock: ing.minStock,
        targetStock: target,
        incomingQuantity: coming,
        neededQuantity: needed,
        suggestedQuantity: suggested,
        purchaseUnit,
        estimatedCostCents: Math.round(suggested * factor * ing.costPerUnitCents),
      };
      const key = ing.preferredSupplierId;
      let group = groups.get(key);
      if (!group) {
        group = {
          supplierId: key,
          supplierName: key === null ? null : this.deps.suppliers.get(key).name,
          items: [],
          estimatedTotalCents: 0,
        };
        groups.set(key, group);
      }
      group.items.push(item);
      group.estimatedTotalCents += item.estimatedCostCents;
    }
    // fornecedores em ordem alfabética; "sem fornecedor" por último
    const list = [...groups.values()].sort((a, b) =>
      a.supplierName === null ? 1 : b.supplierName === null ? -1 : a.supplierName.localeCompare(b.supplierName),
    );
    return {
      generatedAt: nowIso(),
      groups: list,
      estimatedTotalCents: list.reduce((s, g) => s + g.estimatedTotalCents, 0),
    };
  }

  /**
   * Cria um pedido de compra em rascunho por fornecedor a partir da lista.
   * Insumos sem fornecedor preferido ficam de fora (são devolvidos para
   * comprar manualmente). Como rascunhos contam como "a caminho", rodar de
   * novo não duplica os pedidos.
   */
  generateFromShoppingList(userId: number | null = null): { created: PurchaseOrder[]; withoutSupplier: ShoppingListItem[] } {
    return transaction(this.db, () => {
      const list = this.shoppingList();
      const created: PurchaseOrder[] = [];
      let withoutSupplier: ShoppingListItem[] = [];
      for (const g of list.groups) {
        if (g.supplierId === null) {
          withoutSupplier = withoutSupplier.concat(g.items);
          continue;
        }
        if (!this.deps.suppliers.get(g.supplierId).active) {
          withoutSupplier = withoutSupplier.concat(g.items);
          continue;
        }
        created.push(
          this.create(
            {
              supplierId: g.supplierId,
              notes: "Gerado pela lista de compras",
              items: g.items.map((i) => ({ ingredientId: i.ingredientId, quantity: i.suggestedQuantity, unit: i.purchaseUnit })),
            },
            userId,
          ),
        );
      }
      return { created, withoutSupplier };
    });
  }

  // -------------------------------------------------------------------------
  // Internos
  // -------------------------------------------------------------------------

  private insertItems(purchaseOrderId: number, items: z.output<typeof purchaseItemSchema>[]): void {
    const seen = new Set<number>();
    const insert = this.db.prepare(
      `INSERT INTO purchase_order_items (purchase_order_id, ingredient_id, quantity, unit, factor, unit_price_cents)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const item of items) {
      const ing = this.deps.ingredients.get(item.ingredientId);
      if (!ing.active) throw new ConflictError(`Insumo "${ing.name}" está inativo`);
      if (seen.has(ing.id)) throw new AppError(`Insumo "${ing.name}" repetido no pedido de compra`);
      seen.add(ing.id);
      const unit = item.unit ?? ing.purchaseUnit ?? ing.unit;
      const factor = this.deps.ingredients.unitFactor(ing.id, unit);
      const price = item.unitPriceCents ?? Math.round(ing.costPerUnitCents * factor);
      insert.run(purchaseOrderId, ing.id, item.quantity, unit, factor, price);
    }
  }
}

function toItem(r: Row): PurchaseItem {
  const received = r.received_quantity !== null;
  return {
    id: r.id,
    ingredientId: r.ingredient_id,
    ingredientName: r.ingredient_name,
    stockUnit: r.stock_unit,
    quantity: r.quantity,
    unit: r.unit,
    factor: r.factor,
    stockQuantity: roundQty(r.quantity * r.factor),
    unitPriceCents: r.unit_price_cents,
    totalCents: Math.round(r.quantity * r.unit_price_cents),
    receivedQuantity: r.received_quantity,
    receivedPriceCents: r.received_price_cents,
    receivedTotalCents: received ? Math.round(r.received_quantity * r.received_price_cents) : null,
    expiresAt: r.expires_at,
    batchCode: r.batch_code,
  };
}

function formatQty(n: number): string {
  return String(roundQty(n)).replace(".", ",");
}
