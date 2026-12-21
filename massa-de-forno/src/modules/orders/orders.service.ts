import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { cents, dateOnly } from "../../shared/validation.js";
import type { IngredientsService } from "../ingredients/ingredients.service.js";
import type { ProductsService } from "../products/products.service.js";
import type { TablesService } from "../tables/tables.service.js";
import {
  assertPaymentsMatch,
  paymentsSchema,
  type ReceivablesService,
  type Receivable,
} from "../receivables/receivables.service.js";

// ---------------------------------------------------------------------------
// Regras de status
// ---------------------------------------------------------------------------
export const ORDER_TYPES = ["mesa", "balcao", "delivery"] as const;
export const ORDER_STATUSES = ["aberto", "em_preparo", "pronto", "entregue", "fechado", "cancelado"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Fluxo da cozinha/atendimento:
 *   aberto -> em_preparo -> pronto -> entregue
 * "entregue" = pedido concluído (chegou à mesa/cliente).
 * "fechado" = pago. "cancelado" tem endpoint próprio: /cancel.
 *
 * Como cada tipo é pago:
 * - mesa: o pedido NÃO é pago sozinho. Ele fica na conta da mesa (bills), que
 *   junta todos os pedidos; ao pagar a conta, os pedidos viram "fechado" e a
 *   mesa é liberada. O cliente pode continuar pedindo enquanto a conta está aberta.
 * - balcão e delivery: cada pedido é pago com /close.
 * Para delivery, "entregue" significa que o pedido chegou ao cliente — a
 * entrega em si é feita por fora do sistema (motoboy próprio, app parceiro...).
 */
const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  aberto: "em_preparo",
  em_preparo: "pronto",
  pronto: "entregue",
};

const FINAL_STATUSES: OrderStatus[] = ["fechado", "cancelado"];


// ---------------------------------------------------------------------------
// Validações
// ---------------------------------------------------------------------------
export const orderItemSchema = z.object({
  productId: z.number().int().positive(),
  quantity: z.number().int().positive().default(1),
  notes: z.string().trim().optional(),
});

export const createOrderSchema = z
  .object({
    type: z.enum(ORDER_TYPES),
    tableId: z.number().int().positive().optional(),
    customerName: z.string().trim().optional(),
    customerPhone: z.string().trim().optional(),
    deliveryAddress: z.string().trim().optional(),
    deliveryFeeCents: cents.optional(),
    serviceFeePercent: z.number().min(0).max(100).optional(),
    notes: z.string().trim().optional(),
    items: z.array(orderItemSchema).default([]),
  })
  .superRefine((o, ctx) => {
    if (o.type === "mesa" && !o.tableId) {
      ctx.addIssue({ code: "custom", path: ["tableId"], message: "Pedido de mesa exige tableId" });
    }
    if (o.type !== "mesa" && o.tableId) {
      ctx.addIssue({ code: "custom", path: ["tableId"], message: "Somente pedidos de mesa têm tableId" });
    }
    if (o.type === "mesa" && o.serviceFeePercent !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["serviceFeePercent"],
        message: "Na mesa, a taxa de serviço é definida na conta da mesa",
      });
    }
    if (o.type === "delivery") {
      if (!o.deliveryAddress) {
        ctx.addIssue({ code: "custom", path: ["deliveryAddress"], message: "Delivery exige endereço" });
      }
      if (!o.customerPhone) {
        ctx.addIssue({ code: "custom", path: ["customerPhone"], message: "Delivery exige telefone" });
      }
    } else if (o.deliveryAddress || o.deliveryFeeCents) {
      ctx.addIssue({ code: "custom", path: ["type"], message: "Endereço/taxa de entrega só em delivery" });
    }
  });

export const updateOrderSchema = z.object({
  customerName: z.string().trim().nullable().optional(),
  customerPhone: z.string().trim().nullable().optional(),
  deliveryAddress: z.string().trim().optional(),
  deliveryFeeCents: cents.optional(),
  serviceFeePercent: z.number().min(0).max(100).optional(),
  discountCents: cents.optional(),
  notes: z.string().trim().nullable().optional(),
});

export const closeOrderSchema = z.object({
  discountCents: cents.optional(),
  payments: paymentsSchema.min(1, "Informe ao menos uma forma de pagamento"),
});

export const cancelOrderSchema = z.object({ reason: z.string().trim().min(1, "Informe o motivo") });

export const orderFiltersSchema = z.object({
  status: z.enum([...ORDER_STATUSES, "ativos"]).optional(), // "ativos" = não fechados/cancelados
  type: z.enum(ORDER_TYPES).optional(),
  billId: z.coerce.number().int().positive().optional(), // pedidos de uma conta de mesa
  date: dateOnly.optional(), // dia de criação (YYYY-MM-DD, UTC)
});

// ---------------------------------------------------------------------------
// Tipos de saída
// ---------------------------------------------------------------------------
export interface OrderItem {
  id: number;
  productId: number;
  productName: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  notes: string | null;
  stockConsumed: boolean;
}

export interface OrderTotals {
  subtotalCents: number;
  serviceFeeCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  totalCents: number;
}

export interface Order {
  id: number;
  type: OrderType;
  status: OrderStatus;
  tableId: number | null;
  billId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  serviceFeePercent: number;
  notes: string | null;
  cancelReason: string | null;
  createdBy: number | null;
  items: OrderItem[];
  totals: OrderTotals;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

type Row = Record<string, any>;

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------
export class OrdersService {
  constructor(
    private readonly db: Database,
    private readonly deps: {
      ingredients: IngredientsService;
      products: ProductsService;
      tables: TablesService;
      receivables: ReceivablesService;
    },
  ) {}

  list(input: z.input<typeof orderFiltersSchema> = {}): Order[] {
    const f = orderFiltersSchema.parse(input);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (f.status === "ativos") {
      where.push("status NOT IN ('fechado','cancelado')");
    } else if (f.status) {
      where.push("status = ?");
      params.push(f.status);
    }
    if (f.type) {
      where.push("type = ?");
      params.push(f.type);
    }
    if (f.billId) {
      where.push("bill_id = ?");
      params.push(f.billId);
    }
    if (f.date) {
      where.push("substr(created_at, 1, 10) = ?");
      params.push(f.date);
    }
    const rows = this.db
      .prepare(`SELECT * FROM orders ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC`)
      .all(...params) as Row[];
    return rows.map((r) => this.toOrder(r));
  }

  get(id: number): Order {
    const row = this.db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Pedido", id);
    return this.toOrder(row);
  }

  /** `userId` = quem lançou o pedido (garçom), usado nos relatórios. */
  create(input: z.input<typeof createOrderSchema>, userId: number | null = null): Order {
    const d = createOrderSchema.parse(input);
    return transaction(this.db, () => {
      // Pedido de mesa entra na conta aberta da mesa (abre uma se for o primeiro).
      const billId = d.type === "mesa" ? this.deps.tables.ensureOpenBill(d.tableId!, userId) : null;
      const now = nowIso();
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO orders (type, table_id, bill_id, customer_name, customer_phone, delivery_address, delivery_fee_cents,
                               service_fee_percent, notes, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          d.type,
          d.tableId ?? null,
          billId,
          d.customerName ?? null,
          d.customerPhone ?? null,
          d.deliveryAddress ?? null,
          d.deliveryFeeCents ?? 0,
          d.serviceFeePercent ?? 0,
          d.notes ?? null,
          userId,
          now,
          now,
        );
      const id = Number(lastInsertRowid);
      for (const item of d.items) this.insertItem(id, item, false);
      return this.get(id);
    });
  }

  update(id: number, input: z.input<typeof updateOrderSchema>): Order {
    const d = updateOrderSchema.parse(input);
    const o = this.assertActive(id);
    if (o.type !== "delivery" && (d.deliveryAddress !== undefined || d.deliveryFeeCents !== undefined)) {
      throw new AppError("Endereço/taxa de entrega só em delivery");
    }
    if (o.type === "mesa" && (d.serviceFeePercent !== undefined || d.discountCents !== undefined)) {
      throw new AppError("Na mesa, taxa de serviço e desconto são definidos na conta da mesa");
    }
    this.db
      .prepare(
        `UPDATE orders SET customer_name = ?, customer_phone = ?, delivery_address = ?, delivery_fee_cents = ?,
                           service_fee_percent = ?, discount_cents = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        d.customerName === undefined ? o.customerName : d.customerName,
        d.customerPhone === undefined ? o.customerPhone : d.customerPhone,
        d.deliveryAddress ?? o.deliveryAddress,
        d.deliveryFeeCents ?? o.totals.deliveryFeeCents,
        d.serviceFeePercent ?? o.serviceFeePercent,
        d.discountCents ?? o.totals.discountCents,
        d.notes === undefined ? o.notes : d.notes,
        nowIso(),
        id,
      );
    return this.get(id);
  }

  /**
   * Adiciona um item. Se o pedido já foi para a cozinha, o item é baixado do
   * estoque na hora e o pedido volta para "em_preparo" (a cozinha tem algo novo).
   */
  addItem(orderId: number, input: z.input<typeof orderItemSchema>): Order {
    const item = orderItemSchema.parse(input);
    return transaction(this.db, () => {
      const o = this.assertActive(orderId);
      const sentToKitchen = o.status !== "aberto";
      this.insertItem(orderId, item, sentToKitchen);
      if (sentToKitchen && o.status !== "em_preparo") this.writeStatus(orderId, "em_preparo");
      else this.touch(orderId);
      return this.get(orderId);
    });
  }

  /** Remove um item ainda não preparado (antes de ir para a cozinha). */
  removeItem(orderId: number, itemId: number): Order {
    return transaction(this.db, () => {
      const o = this.assertActive(orderId);
      const item = o.items.find((i) => i.id === itemId);
      if (!item) throw new NotFoundError("Item", itemId);
      if (item.stockConsumed) {
        throw new ConflictError("Item já foi para a cozinha; não pode ser removido (registre um desconto se necessário)");
      }
      this.db.prepare("DELETE FROM order_items WHERE id = ?").run(itemId);
      this.touch(orderId);
      return this.get(orderId);
    });
  }

  /** Avança o pedido para o próximo status do fluxo (aberto -> em_preparo -> pronto -> entregue). */
  advance(orderId: number): Order {
    return transaction(this.db, () => {
      const o = this.assertActive(orderId);
      const next = NEXT_STATUS[o.status];
      if (!next) throw new ConflictError(`Pedido #${orderId} está "${o.status}" e não tem próximo passo; use /close`);
      if (next === "em_preparo") {
        if (o.items.length === 0) throw new AppError("Pedido sem itens não pode ir para a cozinha");
        this.consumeStock(o);
      }
      this.writeStatus(orderId, next);
      return this.get(orderId);
    });
  }

  /**
   * Fecha (recebe) um pedido de balcão/delivery: aplica desconto, valida que os
   * pagamentos somam o total, baixa o estoque pendente e gera as contas a receber.
   * Pedidos de mesa são pagos pela conta da mesa (BillsService.close).
   */
  close(orderId: number, input: z.input<typeof closeOrderSchema>): { order: Order; receivables: Receivable[] } {
    const d = closeOrderSchema.parse(input);
    return transaction(this.db, () => {
      let o = this.assertActive(orderId);
      if (o.type === "mesa") {
        throw new ConflictError(
          `Pedido #${orderId} é da mesa: ele é pago junto com a conta da mesa (POST /bills/${o.billId}/close)`,
        );
      }
      if (o.items.length === 0) throw new AppError("Pedido sem itens não pode ser fechado; cancele-o");
      if (d.discountCents !== undefined) {
        this.db.prepare("UPDATE orders SET discount_cents = ? WHERE id = ?").run(d.discountCents, orderId);
        o = this.get(orderId);
      }
      if (o.totals.totalCents < 0) throw new AppError("Desconto maior que o valor do pedido");

      assertPaymentsMatch(d.payments, o.totals.totalCents, o.customerName);

      this.consumeStock(o);
      const now = nowIso();
      this.db
        .prepare("UPDATE orders SET status = 'fechado', closed_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, orderId);

      const receivables = d.payments.map((p) =>
        this.deps.receivables.createFromSale({
          description: `Pedido #${orderId} (${o.type})`,
          orderId,
          paymentMethod: p.method,
          amountCents: p.amountCents,
          customerName: o.customerName,
          dueDate: p.dueDate,
        }),
      );
      return { order: this.get(orderId), receivables };
    });
  }

  /**
   * Cancela o pedido. Insumos já usados na cozinha NÃO voltam ao estoque (desperdício).
   * Na mesa, cancelar um pedido não libera a mesa: ela continua com a conta aberta.
   */
  cancel(orderId: number, input: z.input<typeof cancelOrderSchema>): Order {
    const { reason } = cancelOrderSchema.parse(input);
    return transaction(this.db, () => {
      this.assertActive(orderId);
      const now = nowIso();
      this.db
        .prepare("UPDATE orders SET status = 'cancelado', cancel_reason = ?, closed_at = ?, updated_at = ? WHERE id = ?")
        .run(reason, now, now, orderId);
      return this.get(orderId);
    });
  }

  // -------------------------------------------------------------------------
  // Auxiliares
  // -------------------------------------------------------------------------
  private insertItem(orderId: number, item: z.infer<typeof orderItemSchema>, consumeNow: boolean): void {
    const product = this.deps.products.get(item.productId);
    if (!product.active) throw new AppError(`Produto "${product.name}" está fora do cardápio`);
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(orderId, product.id, item.quantity, product.priceCents, item.notes ?? null, nowIso());
    if (consumeNow) this.consumeItem(orderId, Number(lastInsertRowid), product.id, item.quantity);
  }

  /** Baixa do estoque todos os itens do pedido que ainda não foram baixados. */
  private consumeStock(order: Order): void {
    for (const item of order.items) {
      if (!item.stockConsumed) this.consumeItem(order.id, item.id, item.productId, item.quantity);
    }
  }

  private consumeItem(orderId: number, itemId: number, productId: number, quantity: number): void {
    for (const r of this.deps.products.getRecipe(productId)) {
      this.deps.ingredients.consume(r.ingredientId, r.quantity * quantity, orderId);
    }
    this.db.prepare("UPDATE order_items SET stock_consumed = 1 WHERE id = ?").run(itemId);
  }

  private assertActive(id: number): Order {
    const o = this.get(id);
    if (FINAL_STATUSES.includes(o.status)) throw new ConflictError(`Pedido #${id} já está "${o.status}"`);
    return o;
  }

  private writeStatus(id: number, status: OrderStatus): void {
    this.db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), id);
  }

  private touch(id: number): void {
    this.db.prepare("UPDATE orders SET updated_at = ? WHERE id = ?").run(nowIso(), id);
  }

  private toOrder(r: Row): Order {
    const items = (
      this.db
        .prepare(
          `SELECT oi.*, p.name AS product_name FROM order_items oi
           JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY oi.id`,
        )
        .all(r.id) as Row[]
    ).map(
      (i): OrderItem => ({
        id: i.id,
        productId: i.product_id,
        productName: i.product_name,
        quantity: i.quantity,
        unitPriceCents: i.unit_price_cents,
        totalCents: i.quantity * i.unit_price_cents,
        notes: i.notes,
        stockConsumed: i.stock_consumed === 1,
      }),
    );
    const subtotalCents = items.reduce((s, i) => s + i.totalCents, 0);
    const serviceFeeCents = Math.round((subtotalCents * r.service_fee_percent) / 100);
    const totals: OrderTotals = {
      subtotalCents,
      serviceFeeCents,
      deliveryFeeCents: r.delivery_fee_cents,
      discountCents: r.discount_cents,
      totalCents: subtotalCents + serviceFeeCents + r.delivery_fee_cents - r.discount_cents,
    };
    return {
      id: r.id,
      type: r.type,
      status: r.status,
      tableId: r.table_id,
      billId: r.bill_id,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      deliveryAddress: r.delivery_address,
      serviceFeePercent: r.service_fee_percent,
      notes: r.notes,
      cancelReason: r.cancel_reason,
      createdBy: r.created_by,
      items,
      totals,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      closedAt: r.closed_at,
    };
  }
}
