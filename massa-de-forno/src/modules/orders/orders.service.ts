import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { addDays, formatLocalDateTime, localParts, minutesBetween, nowIso, today } from "../../shared/dates.js";
import { cents, dateOnly } from "../../shared/validation.js";
import type { IngredientsService } from "../ingredients/ingredients.service.js";
import type { AuditService } from "../audit/audit.service.js";
import type { LoyaltyReward, LoyaltyService } from "../loyalty/loyalty.service.js";
import type { ProductsService } from "../products/products.service.js";
import type { TablesService } from "../tables/tables.service.js";
import { CUSTOMER_LIMITS, type CustomersService } from "../customers/customers.service.js";
import { ADMIN, type AuthUser, type Role } from "../../shared/auth.js";
import {
  paymentsSchema,
  type ReceivablesService,
  type Receivable,
} from "../receivables/receivables.service.js";

// ---------------------------------------------------------------------------
// Regras de status
// ---------------------------------------------------------------------------

/** Desconto de um cupom sobre os itens: % arredondado ou valor fixo (até o valor dos itens). */
export function couponDiscountCents(kind: "percent" | "fixed", value: number, subtotalCents: number): number {
  return kind === "percent" ? Math.round((subtotalCents * value) / 100) : Math.min(value, subtotalCents);
}

export const ORDER_TYPES = ["mesa", "balcao", "delivery"] as const;
export const ORDER_STATUSES = ["aberto", "em_preparo", "pronto", "entregue", "fechado", "cancelado"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * STATUS POR ITEM (o que a cozinha controla):
 *   pendente -> na_fila -> em_preparo -> pronto -> entregue   (ou cancelado)
 * - pendente:   lançado pelo garçom, ainda não enviado à cozinha
 * - na_fila:    enviado à cozinha (POST /orders/:id/send), aguardando começar
 * - em_preparo: a cozinha começou a preparar
 * - pronto:     pronto para servir/retirar
 * - entregue:   chegou ao cliente
 * Cada passagem grava a hora (sent_at, started_at, ready_at, delivered_at),
 * o que permite medir o tempo de fila, de preparo e de espera para servir.
 *
 * STATUS DO PEDIDO: calculado a partir dos itens —
 *   aberto (tem item pendente) | em_preparo (algo na fila ou preparando)
 *   | pronto (tudo pronto ou entregue) | entregue (tudo entregue);
 * mais os finais "fechado" (pago) e "cancelado".
 *
 * Como cada tipo é pago:
 * - mesa: o pedido NÃO é pago sozinho; fica na conta da mesa (bills), que é
 *   paga de uma vez e só então libera a mesa.
 * - balcão e delivery: cada pedido é pago com /close (pode ser antes de ficar
 *   pronto; a cozinha continua acompanhando os itens normalmente).
 * Delivery: o sistema só registra; a entrega em si é feita por fora.
 */
export const ITEM_STATUSES = ["pendente", "na_fila", "em_preparo", "pronto", "entregue", "cancelado"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

const ITEM_FLOW: ItemStatus[] = ["pendente", "na_fila", "em_preparo", "pronto", "entregue"];
const NEXT_ITEM_STATUS: Partial<Record<ItemStatus, ItemStatus>> = {
  na_fila: "em_preparo",
  em_preparo: "pronto",
  pronto: "entregue",
};
/** Coluna que guarda a hora em que o item ENTROU em cada status. */
const STATUS_TIME_COLUMN: Partial<Record<ItemStatus, string>> = {
  na_fila: "sent_at",
  em_preparo: "started_at",
  pronto: "ready_at",
  entregue: "delivered_at",
  cancelado: "canceled_at",
};

const FINAL_STATUSES: OrderStatus[] = ["fechado", "cancelado"];

/** Largura da comanda (impressora térmica de 80 mm, fonte padrão). */
const TICKET_WIDTH = 42;

// ---------------------------------------------------------------------------
// Validações
// ---------------------------------------------------------------------------
/** Limites dos pedidos da equipe (o pedido do QR tem os seus, menores). */
export const ORDER_LIMITS = {
  quantity: 99,
  customerName: CUSTOMER_LIMITS.name,
  customerPhone: CUSTOMER_LIMITS.phone,
  // cabe o endereço do cadastro + " - " + complemento (a tela junta os dois)
  deliveryAddress: CUSTOMER_LIMITS.address + 3 + CUSTOMER_LIMITS.addressNotes,
  orderNotes: 300,
  itemNotes: 200,
  reason: 200,
};
const LIM = ORDER_LIMITS;

export const orderItemSchema = z.object({
  productId: z.number().int().positive(),
  quantity: z.number().int().positive().max(LIM.quantity, `No máximo ${LIM.quantity} por item`).default(1),
  notes: z.string().trim().max(LIM.itemNotes).optional(),
  /** Para combos: uma escolha por unidade pedida em cada grupo. */
  choices: z
    .array(
      z.object({
        groupId: z.number().int().positive(),
        productId: z.number().int().positive(),
        notes: z.string().trim().max(LIM.itemNotes).optional(), // observação só desta escolha (ex.: "sem gelo")
      }),
    )
    .default([]),
});

export const createOrderSchema = z
  .object({
    type: z.enum(ORDER_TYPES),
    tableId: z.number().int().positive().optional(),
    /** Comanda individual dentro da conta da mesa (opcional). */
    tabId: z.number().int().positive().optional(),
    /** Cliente cadastrado: nome, telefone e endereço vêm do cadastro se não forem informados. */
    customerId: z.number().int().positive().optional(),
    customerName: z.string().trim().max(LIM.customerName).optional(),
    customerPhone: z.string().trim().max(LIM.customerPhone).optional(),
    deliveryAddress: z.string().trim().max(LIM.deliveryAddress).optional(),
    deliveryFeeCents: cents.optional(),
    serviceFeePercent: z.number().min(0).max(100).optional(),
    notes: z.string().trim().max(LIM.orderNotes).optional(),
    items: z.array(orderItemSchema).default([]),
    /** true = já envia os itens para a cozinha ao criar o pedido. */
    send: z.boolean().default(false),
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
    if (o.type !== "mesa" && o.tabId) {
      ctx.addIssue({ code: "custom", path: ["tabId"], message: "Comanda individual só existe em pedidos de mesa" });
    }
    // Com cliente cadastrado, endereço e telefone podem vir do cadastro (conferido no serviço).
    if (o.type === "delivery" && !o.customerId) {
      if (!o.deliveryAddress) {
        ctx.addIssue({ code: "custom", path: ["deliveryAddress"], message: "Delivery exige endereço" });
      }
      if (!o.customerPhone) {
        ctx.addIssue({ code: "custom", path: ["customerPhone"], message: "Delivery exige telefone" });
      }
    } else if (o.type !== "delivery" && (o.deliveryAddress || o.deliveryFeeCents)) {
      ctx.addIssue({ code: "custom", path: ["type"], message: "Endereço/taxa de entrega só em delivery" });
    }
  });

export const updateOrderSchema = z.object({
  tabId: z.number().int().positive().nullable().optional(), // mudar o pedido de comanda (mesa)
  customerId: z.number().int().positive().nullable().optional(),
  customerName: z.string().trim().max(LIM.customerName).nullable().optional(),
  customerPhone: z.string().trim().max(LIM.customerPhone).nullable().optional(),
  deliveryAddress: z.string().trim().max(LIM.deliveryAddress).optional(),
  deliveryFeeCents: cents.optional(),
  serviceFeePercent: z.number().min(0).max(100).optional(),
  discountCents: cents.optional(),
  notes: z.string().trim().max(LIM.orderNotes).nullable().optional(),
});

export const closeOrderSchema = z.object({
  discountCents: cents.optional(),
  // Pode vir vazio só quando o total é zero (ex.: pedido só com o prêmio de fidelidade)
  payments: paymentsSchema.default([]),
});

export const cancelSchema = z.object({ reason: z.string().trim().min(1, "Informe o motivo").max(LIM.reason) });

/** Pedido feito pelo cliente no QR code da mesa: só itens, nome e observação, com limites. */
export const customerOrderSchema = z.object({
  customerName: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(200).optional(),
  items: z
    .array(
      orderItemSchema.extend({
        quantity: z.number().int().positive().max(20).default(1),
        notes: z.string().trim().max(140).optional(),
        choices: z
          .array(
            z.object({
              groupId: z.number().int().positive(),
              productId: z.number().int().positive(),
              notes: z.string().trim().max(140).optional(),
            }),
          )
          .max(40)
          .default([]),
      }),
    )
    .min(1, "Escolha pelo menos um item")
    .max(20),
});

/** Quantos pedidos do QR code podem esperar o garçom ao mesmo tempo na mesma mesa. */
export const MAX_WAITING_CUSTOMER_ORDERS = 3;
/** Máximo de unidades num pedido do QR code (soma das quantidades). */
export const MAX_CUSTOMER_ORDER_UNITS = 30;

/** Situação do pedido do QR code como o cliente vê. */
export type CustomerOrderStatus = "aguardando" | "na_cozinha" | "pronto" | "entregue" | "fechado" | "recusado";

/** O que o cliente vê do próprio pedido (sem dados da equipe). */
export interface CustomerOrderView {
  id: number;
  status: CustomerOrderStatus;
  items: { name: string; quantity: number; choices: string[]; notes: string | null }[];
  totalCents: number;
  createdAt: string;
}

export const orderFiltersSchema = z.object({
  status: z.enum([...ORDER_STATUSES, "ativos"]).optional(), // "ativos" = não fechados/cancelados
  type: z.enum(ORDER_TYPES).optional(),
  billId: z.coerce.number().int().positive().optional(), // pedidos de uma conta de mesa
  date: dateOnly.optional(), // dia de criação (YYYY-MM-DD, no fuso do restaurante)
  closedDate: dateOnly.optional(), // dia em que foi pago/cancelado (fuso do restaurante)
});

export const kitchenFiltersSchema = z.object({
  sector: z.string().trim().toLowerCase().optional(),
  // mostrar também os prontos aguardando entrega (cuidado: na query tudo é texto, "false" não é false)
  includeReady: z.preprocess((v) => v === undefined || v === true || v === "true", z.boolean()),
});

// ---------------------------------------------------------------------------
// Tipos de saída
// ---------------------------------------------------------------------------
export interface ItemTimes {
  createdAt: string;
  sentAt: string | null;
  startedAt: string | null;
  readyAt: string | null;
  deliveredAt: string | null;
  canceledAt: string | null;
  /** Minutos em cada etapa (null se a etapa ainda não terminou). */
  queueMinutes: number | null; // na fila: enviado -> começou
  prepMinutes: number | null; // preparo: começou -> pronto
  waitDeliveryMinutes: number | null; // pronto -> entregue
  totalMinutes: number | null; // enviado -> entregue
}

export interface OrderItem {
  id: number;
  productId: number;
  productName: string;
  sector: string;
  quantity: number;
  unitPriceCents: number;
  /** Valor cobrado (0 se cancelado; 0 nos itens de dentro de um combo). */
  totalCents: number;
  notes: string | null;
  status: ItemStatus;
  sendBatch: number | null;
  stockConsumed: boolean;
  cancelReason: string | null;
  /** Combo: item pai e nome do grupo de escolha. */
  parentItemId: number | null;
  comboGroupName: string | null;
  /** Combo: as escolhas (cada uma com seu status na cozinha). */
  children: OrderItem[];
  times: ItemTimes;
}

export interface OrderTotals {
  subtotalCents: number;
  serviceFeeCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  /** Gorjeta (pedido online); entra no total a pagar. */
  tipCents: number;
  totalCents: number;
}

/** Dados do pedido online (cardápio): como o cliente quer pagar e o cupom usado. */
export interface OnlineOrderInfo {
  paymentPreference: "pix" | "dinheiro" | "cartao" | null;
  /** Dinheiro: troco para quanto. */
  changeForCents: number | null;
  couponCode: string | null;
}

export interface Order {
  id: number;
  type: OrderType;
  status: OrderStatus;
  tableId: number | null;
  billId: number | null;
  tabId: number | null;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  serviceFeePercent: number;
  notes: string | null;
  cancelReason: string | null;
  /** "cliente" = feito pelo QR code da mesa (espera o garçom confirmar); "equipe" = lançado pela equipe. */
  source: "equipe" | "cliente";
  createdBy: number | null;
  /** Nome de quem lançou (da equipe; null nos pedidos do QR). */
  createdByName: string | null;
  /** Itens de primeiro nível; combos trazem as escolhas em `children`. */
  items: OrderItem[];
  totals: OrderTotals;
  /** Pedido feito pelo cardápio online (delivery/retirada); null nos outros. */
  online: OnlineOrderInfo | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

/** Comanda de um setor, pronta para imprimir. */
export interface Ticket {
  orderId: number;
  sendBatch: number;
  sector: string;
  text: string;
}

export interface KitchenEntry {
  itemId: number;
  orderId: number;
  orderType: OrderType;
  tableNumber: number | null;
  customerName: string | null;
  productName: string;
  comboName: string | null;
  quantity: number;
  notes: string | null;
  /** Observação do pedido inteiro (ex.: "trazer as bebidas primeiro"). */
  orderNotes: string | null;
  sector: string;
  status: ItemStatus;
  sendBatch: number | null;
  sentAt: string;
  /** Quando entrou no status atual (para o cronômetro da tela). */
  statusSince: string;
  /** Minutos desde que foi enviado e desde que entrou no status atual. */
  minutesSinceSent: number;
  minutesInStatus: number;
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
      customers: CustomersService;
      loyalty: LoyaltyService;
      audit: AuditService;
    },
  ) {}

  /**
   * O que cada perfil vê do pedido. A cozinha prepara: precisa do nome (chamar o cliente),
   * não do telefone nem do endereço de entrega (minimização, LGPD). As rotas chamam isto
   * antes de responder.
   */
  /**
   * Pagamentos de um pedido de balcão/delivery (forma e valor, sem dado de cliente). Pedido
   * de mesa é pago na conta da mesa: lista vazia.
   */
  payments(orderId: number): { method: string; methodName: string; amountCents: number }[] {
    return this.db
      .prepare(
        `SELECT r.payment_method AS method, pm.name AS methodName, r.amount_cents AS amountCents
         FROM receivables r JOIN payment_methods pm ON pm.code = r.payment_method
         WHERE r.order_id = ? AND r.status <> 'cancelada' ORDER BY r.id`,
      )
      .all(orderId) as { method: string; methodName: string; amountCents: number }[];
  }

  viewFor(role: Role, order: Order): Order {
    if (role !== "cozinha") return order;
    return { ...order, customerId: null, customerPhone: null, deliveryAddress: null };
  }

  /**
   * Lista de pedidos. `role` = perfil de quem pede: quem não é gestão (garçom, caixa,
   * cozinha) só recebe pedidos ativos ou criados hoje (fuso do restaurante), não o histórico
   * inteiro com nomes, telefones e endereços de clientes; os demais filtros continuam valendo
   * por cima disso. Exceção: `billId` de uma conta de mesa que o perfil enxerga (aberta ou
   * aberta hoje, ver `isCurrentBill`) traz todos os pedidos dela (a conta pode ter começado
   * ontem ou ter absorvido a conta de outra mesa). Sem `role` (uso interno): sem corte.
   */
  list(input: z.input<typeof orderFiltersSchema> = {}, role?: Role): Order[] {
    const f = orderFiltersSchema.parse(input);
    const where: string[] = [];
    const params: (string | number)[] = [];
    const cut = isRestrictedRole(role) && !(f.billId !== undefined && this.isBillCurrent(f.billId));
    if (cut && f.status !== "ativos") {
      // Corte grosso no banco (48 h); o "hoje" no fuso local é conferido abaixo.
      where.push("(status NOT IN ('fechado','cancelado') OR created_at >= ? OR closed_at >= ?)");
      const since = new Date(Date.now() - 48 * 3600_000).toISOString();
      params.push(since, since);
    }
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
      // Corte grosso em UTC (um dia de folga de cada lado); o dia local é conferido abaixo.
      where.push("created_at >= ? AND created_at < ?");
      params.push(`${addDays(f.date, -1)}T00:00:00`, `${addDays(f.date, 2)}T00:00:00`);
    }
    if (f.closedDate) {
      where.push("closed_at >= ? AND closed_at < ?");
      params.push(`${addDays(f.closedDate, -1)}T00:00:00`, `${addDays(f.closedDate, 2)}T00:00:00`);
    }
    const rows = this.db
      .prepare(`SELECT * FROM orders ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC`)
      .all(...params) as Row[];
    const day = today();
    let visible = cut ? rows.filter((r) => isCurrentOrder(r, day)) : rows;
    if (f.date) visible = visible.filter((r) => localParts(r.created_at).date === f.date);
    if (f.closedDate) visible = visible.filter((r) => r.closed_at && localParts(r.closed_at).date === f.closedDate);
    return visible.map((r) => this.toOrder(r));
  }

  /**
   * Pedido pelo id. Com `role` de quem não é gestão: mesmo corte da lista (ativo, criado
   * hoje ou de uma conta de mesa aberta ou aberta hoje); fora disso, 404. Sem `role` (uso
   * interno): qualquer um.
   */
  get(id: number, role?: Role): Order {
    const row = this.db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Pedido", id);
    if (
      isRestrictedRole(role) &&
      !isCurrentOrder(row, today()) &&
      !(row.bill_id !== null && this.isBillCurrent(row.bill_id))
    ) {
      throw new NotFoundError("Pedido", id);
    }
    return this.toOrder(row);
  }

  /**
   * Vários pedidos de uma vez (uso interno, sem corte por perfil), do mais antigo para o mais
   * novo. Os itens vêm numa consulta só: buscar um por um trava os relatórios de períodos longos.
   */
  getMany(ids: number[]): Order[] {
    const list = JSON.stringify(ids);
    const items = new Map<number, Row[]>();
    for (const i of this.db
      .prepare(`${ITEM_SELECT} WHERE oi.order_id IN (SELECT value FROM json_each(?)) ORDER BY oi.id`)
      .all(list) as Row[]) {
      const own = items.get(i.order_id);
      if (own) own.push(i);
      else items.set(i.order_id, [i]);
    }
    const rows = this.db.prepare("SELECT * FROM orders WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").all(list) as Row[];
    return rows.map((r) => this.toOrder(r, items.get(r.id) ?? []));
  }

  /**
   * Para as ações por id (avançar, enviar, servir, comanda...): quem não é gestão só age
   * sobre o pedido que pode ver (mesmo corte de `get`); fora disso, 404. Evita ler ou mexer
   * em pedido antigo trocando o id na URL.
   */
  assertVisible(id: number, role?: Role): void {
    this.get(id, role);
  }

  /** Conta de mesa que garçom/caixa enxergam: aberta, aberta hoje ou fechada hoje (ver BillsService). */
  private isBillCurrent(billId: number): boolean {
    const b = this.db.prepare("SELECT status, opened_at, closed_at FROM table_bills WHERE id = ?").get(billId) as Row | undefined;
    return !!b && isCurrentBill(b, today());
  }

  /**
   * `userId` = quem lançou o pedido (garçom), usado nos relatórios. `viewer` = quem pede:
   * garçom/caixa só ligam o pedido a cliente ativo (inativo dá 404, ver CustomersService.get).
   */
  create(
    input: z.input<typeof createOrderSchema>,
    userId: number | null = null,
    source: Order["source"] = "equipe",
    viewer?: AuthUser,
  ): Order {
    const d = createOrderSchema.parse(input);
    return transaction(this.db, () => {
      // Cliente cadastrado completa nome, telefone e endereço que não vieram no pedido.
      const customer = d.customerId ? this.deps.customers.get(d.customerId, viewer) : null;
      const customerName = d.customerName ?? customer?.name ?? null;
      const customerPhone = d.customerPhone ?? customer?.phone ?? null;
      const deliveryAddress =
        d.deliveryAddress ??
        (d.type === "delivery" && customer?.address
          ? [customer.address, customer.addressNotes].filter(Boolean).join(" - ")
          : null);
      if (d.type === "delivery" && (!deliveryAddress || !customerPhone)) {
        throw new AppError("Delivery exige endereço e telefone (informe no pedido ou no cadastro do cliente)");
      }

      // Pedido de mesa entra na conta aberta da mesa (abre uma se for o primeiro).
      const billId = d.type === "mesa" ? this.deps.tables.ensureOpenBill(d.tableId!, userId) : null;
      if (d.tabId) this.assertTabOfBill(d.tabId, billId!);
      const now = nowIso();
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO orders (type, table_id, bill_id, tab_id, customer_id, customer_name, customer_phone, delivery_address,
                               delivery_fee_cents, service_fee_percent, notes, source, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          d.type,
          d.tableId ?? null,
          billId,
          d.tabId ?? null,
          d.customerId ?? null,
          customerName,
          customerPhone,
          deliveryAddress,
          d.deliveryFeeCents ?? 0,
          d.serviceFeePercent ?? 0,
          d.notes ?? null,
          source,
          userId,
          now,
          now,
        );
      const id = Number(lastInsertRowid);
      // Mesa sem nome ganha o nome digitado no primeiro pedido da equipe que tiver nome (os
      // seguintes não trocam). Não usa: pedido do QR (pode ser recusado), pedido de comanda
      // individual (é o nome de uma pessoa, não da mesa) nem o nome do cadastro do cliente (a
      // conta não fica ligada a ele, e o nome sobraria depois de anonimizar).
      const typedName = d.customerName?.trim();
      if (billId && typedName && source === "equipe" && !d.tabId) {
        this.db
          .prepare("UPDATE table_bills SET customer_name = ? WHERE id = ? AND (customer_name IS NULL OR TRIM(customer_name) = '')")
          .run(typedName, billId);
      }
      for (const item of d.items) this.insertItem(id, item);
      if (d.send && d.items.length) this.sendPending(id);
      this.recalcStatus(id);
      return this.get(id);
    });
  }

  /** `viewer` = quem pede (cliente inativo dá 404 para garçom/caixa, como no `create`). */
  update(id: number, input: z.input<typeof updateOrderSchema>, viewer?: AuthUser): Order {
    const d = updateOrderSchema.parse(input);
    const o = this.assertActive(id);
    if (o.type !== "delivery" && (d.deliveryAddress !== undefined || d.deliveryFeeCents !== undefined)) {
      throw new AppError("Endereço/taxa de entrega só em delivery");
    }
    if (o.type === "mesa" && (d.serviceFeePercent !== undefined || d.discountCents !== undefined)) {
      throw new AppError("Na mesa, taxa de serviço e desconto são definidos na conta da mesa");
    }
    if (d.tabId !== undefined && o.type !== "mesa") throw new AppError("Comanda individual só existe em pedidos de mesa");
    if (d.tabId) this.assertTabOfBill(d.tabId, o.billId!);
    if (d.customerId) this.deps.customers.get(d.customerId, viewer);
    // Desconto não pode passar do subtotal + taxas (total negativo não existe).
    const subtotal = o.totals.subtotalCents;
    const maxDiscount =
      subtotal +
      Math.round((subtotal * (d.serviceFeePercent ?? o.serviceFeePercent)) / 100) +
      (d.deliveryFeeCents ?? o.totals.deliveryFeeCents);
    const changesTotal = d.discountCents !== undefined || d.serviceFeePercent !== undefined || d.deliveryFeeCents !== undefined;
    if (changesTotal && (d.discountCents ?? o.totals.discountCents) > maxDiscount) {
      throw new AppError("Desconto maior que o valor do pedido");
    }
    return transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE orders SET tab_id = ?, customer_id = ?, customer_name = ?, customer_phone = ?, delivery_address = ?,
                             delivery_fee_cents = ?, service_fee_percent = ?, discount_cents = ?, notes = ?, updated_at = ?,
                             coupon_id = CASE WHEN ? THEN NULL ELSE coupon_id END
           WHERE id = ?`,
        )
        .run(
          d.tabId === undefined ? o.tabId : d.tabId,
          d.customerId === undefined ? o.customerId : d.customerId,
          d.customerName === undefined ? o.customerName : d.customerName,
          d.customerPhone === undefined ? o.customerPhone : d.customerPhone,
          d.deliveryAddress ?? o.deliveryAddress,
          d.deliveryFeeCents ?? o.totals.deliveryFeeCents,
          d.serviceFeePercent ?? o.serviceFeePercent,
          d.discountCents ?? o.totals.discountCents,
          d.notes === undefined ? o.notes : d.notes,
          nowIso(),
          d.discountCents !== undefined && d.discountCents !== o.totals.discountCents ? 1 : 0, // desconto à mão substitui o cupom
          id,
        );
      this.recordDiscount(id, o.totals.discountCents, d.discountCents, viewer?.id ?? null);
      return this.get(id);
    });
  }

  /** Trilha: desconto do pedido mudou (quem, de quanto para quanto). */
  private recordDiscount(orderId: number, fromCents: number, toCents: number | undefined, actorId: number | null): void {
    if (toCents === undefined || toCents === fromCents) return;
    this.deps.audit.record({ userId: actorId, action: "desconto.pedido", entity: "pedido", entityId: orderId, details: { fromCents, toCents } });
  }

  /** Adiciona um item (fica "pendente" até ser enviado à cozinha com /send). */
  addItem(orderId: number, input: z.input<typeof orderItemSchema>, actorId: number | null = null): Order {
    const item = orderItemSchema.parse(input);
    return transaction(this.db, () => {
      this.assertActive(orderId);
      this.insertItem(orderId, item);
      this.reapplyCoupon(orderId, actorId);
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /** Remove um item que ainda não foi para a cozinha (status "pendente"). */
  removeItem(orderId: number, itemId: number, actorId: number | null = null): Order {
    return transaction(this.db, () => {
      this.assertActive(orderId);
      const item = this.getItemRow(orderId, itemId);
      if (item.parent_item_id) throw new AppError("Item faz parte de um combo; remova o combo inteiro");
      if (item.status !== "pendente") {
        throw new ConflictError("Item já foi para a cozinha; não pode ser removido (um gerente pode cancelá-lo)");
      }
      this.deps.loyalty.releaseByItem(itemId); // se era um prêmio de fidelidade, ele volta
      this.db.prepare("DELETE FROM order_items WHERE id = ? OR parent_item_id = ?").run(itemId, itemId);
      this.reapplyCoupon(orderId, actorId);
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /**
   * Envia os itens pendentes para a cozinha: viram "na_fila", ganham o número
   * do envio (comanda) e os insumos são baixados do estoque.
   * Devolve as comandas por setor, prontas para imprimir.
   */
  send(orderId: number): { order: Order; sendBatch: number; tickets: Ticket[] } {
    return transaction(this.db, () => {
      const o = this.get(orderId);
      if (o.status === "cancelado") throw new ConflictError(`Pedido #${orderId} está cancelado`);
      const batch = this.sendPending(orderId);
      if (batch === null) throw new AppError("Não há itens pendentes para enviar à cozinha");
      this.recalcStatus(orderId);
      return { order: this.get(orderId), sendBatch: batch, tickets: this.tickets(orderId, batch) };
    });
  }

  /**
   * Avança UM item da cozinha (na_fila -> em_preparo -> pronto -> entregue). Com `from`, só
   * avança se o item ainda estiver nesse status: uma tela desatualizada (outro aparelho já
   * mexeu) recebe 409 em vez de pular uma etapa.
   */
  advanceItem(orderId: number, itemId: number, from?: ItemStatus): Order {
    return transaction(this.db, () => {
      this.assertNotCanceled(orderId);
      const item = this.getItemRow(orderId, itemId);
      if (this.hasChildren(itemId)) {
        throw new AppError("Combo: avance cada item escolhido (eles são preparados separadamente)");
      }
      const status = item.status as ItemStatus;
      if (status === "pendente") throw new ConflictError("Item ainda não foi enviado à cozinha (POST /orders/:id/send)");
      if (from && status !== from) {
        throw new ConflictError(`Item ${itemId} já está "${status}" (outro aparelho mexeu nele)`);
      }
      const next = NEXT_ITEM_STATUS[status];
      if (!next) throw new ConflictError(`Item ${itemId} está "${status}" e não tem próximo passo`);
      this.setItemStatus(itemId, next);
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /** Garçom serve tudo o que está pronto: itens "pronto" viram "entregue". */
  deliver(orderId: number): Order {
    return transaction(this.db, () => {
      this.assertNotCanceled(orderId);
      const ready = this.leafRows(orderId).filter((i) => i.status === "pronto");
      if (!ready.length) throw new ConflictError("Nenhum item pronto para entregar");
      for (const i of ready) this.setItemStatus(i.id, "entregue");
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /**
   * Atalho para avançar o pedido inteiro um passo:
   * - se há itens pendentes, envia para a cozinha;
   * - senão, cada item na fila/em preparo/pronto avança uma etapa.
   */
  advance(orderId: number): Order {
    return transaction(this.db, () => {
      const o = this.assertNotCanceled(orderId);
      const leaves = this.leafRows(orderId);
      if (!leaves.length) throw new AppError("Pedido sem itens não pode ir para a cozinha");
      if (leaves.some((i) => i.status === "pendente")) {
        // Pedido do cliente (QR/site) ainda não aceito só vai para a cozinha quando a equipe
        // confirma (POST /orders/:id/send). Depois de aceito, item novo (troca) segue normal.
        if (o.source === "cliente" && !wasAccepted(o)) {
          throw new ConflictError(`Pedido #${orderId} veio do QR code: o garçom confirma no PDV antes de ir para a cozinha`);
        }
        this.sendPending(orderId);
      } else {
        const movable = leaves.filter((i) => NEXT_ITEM_STATUS[i.status as ItemStatus]);
        if (!movable.length) {
          throw new ConflictError(`Pedido #${orderId} está "${o.status}" e não tem próximo passo`);
        }
        for (const i of movable) this.setItemStatus(i.id, NEXT_ITEM_STATUS[i.status as ItemStatus]!);
      }
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /**
   * Cancela um item (inclusive já enviado à cozinha). Ele deixa de ser cobrado;
   * insumos já usados não voltam ao estoque (desperdício). Combo cancela inteiro.
   */
  cancelItem(orderId: number, itemId: number, input: z.input<typeof cancelSchema>, actorId: number | null = null): Order {
    const { reason } = cancelSchema.parse(input);
    return transaction(this.db, () => {
      this.assertActive(orderId);
      const item = this.getItemRow(orderId, itemId);
      if (item.parent_item_id) throw new AppError("Item faz parte de um combo; cancele o combo inteiro");
      if (item.status === "cancelado") throw new ConflictError(`Item ${itemId} já está cancelado`);
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE order_items SET status = 'cancelado', cancel_reason = ?, canceled_at = ?
           WHERE (id = ? OR parent_item_id = ?) AND status != 'cancelado'`,
        )
        .run(reason, now, itemId, itemId);
      this.deps.loyalty.releaseByItem(itemId);
      // O motivo fica no item (cancel_reason); a trilha guarda quem, quando e qual item.
      this.deps.audit.record({ userId: actorId, action: "item.cancelar", entity: "pedido", entityId: orderId, details: { itemId, previousStatus: item.status } });
      this.reapplyCoupon(orderId, actorId);
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /**
   * Fecha (recebe) um pedido de balcão/delivery: aplica desconto, valida que os
   * pagamentos somam o total, envia à cozinha o que estiver pendente e gera as
   * contas a receber. Pedidos de mesa são pagos pela conta da mesa (BillsService).
   */
  close(
    orderId: number,
    input: z.input<typeof closeOrderSchema>,
    actorId: number | null = null,
  ): { order: Order; receivables: Receivable[]; loyaltyReward: LoyaltyReward | null } {
    const d = closeOrderSchema.parse(input);
    return transaction(this.db, () => {
      let o = this.assertActive(orderId);
      if (o.type === "mesa") {
        throw new ConflictError(
          `Pedido #${orderId} é da mesa: ele é pago junto com a conta da mesa (POST /bills/${o.billId}/close)`,
        );
      }
      if (!o.items.some((i) => i.status !== "cancelado")) {
        throw new AppError("Pedido sem itens não pode ser fechado; cancele-o");
      }
      if (d.discountCents !== undefined && d.discountCents !== o.totals.discountCents) {
        // Desconto à mão substitui o cupom (se havia).
        this.db.prepare("UPDATE orders SET discount_cents = ?, coupon_id = NULL WHERE id = ?").run(d.discountCents, orderId);
        this.recordDiscount(orderId, o.totals.discountCents, d.discountCents, actorId);
        o = this.get(orderId);
      }
      // A gorjeta é da equipe: não pode "cobrir" um desconto maior que itens + taxas.
      if (o.totals.totalCents - o.totals.tipCents < 0) throw new AppError("Desconto maior que o valor do pedido");

      this.deps.receivables.assertPayments(d.payments, o.totals.totalCents, o.customerName);

      // Pagou no balcão: o que ainda não foi para a cozinha vai agora.
      this.sendPending(orderId);
      const now = nowIso();
      this.db
        .prepare("UPDATE orders SET status = 'fechado', closed_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, orderId);

      const receivables = d.payments.map((p) =>
        this.deps.receivables.createFromSale({
          description: `Pedido #${orderId} (${o.type})`,
          orderId,
          customerId: o.customerId,
          paymentMethod: p.method,
          amountCents: p.amountCents,
          customerName: o.customerName,
          dueDate: p.dueDate,
        }),
      );
      // Fidelidade: compra paga de cliente cadastrado ganha carimbo
      const reward = this.deps.loyalty.registerSale({
        customerId: o.customerId,
        orderId,
        // Gorjeta não conta para a compra mínima do carimbo.
        totalCents: o.totals.totalCents - o.totals.tipCents,
      });
      return { order: this.get(orderId), receivables, loyaltyReward: reward };
    });
  }

  /**
   * Resgata um prêmio de fidelidade: o produto-prêmio entra no pedido a preço
   * zero. O pedido precisa ser do cliente dono do prêmio (no pedido ou na
   * conta da mesa). Se o item for removido/cancelado, o prêmio volta.
   */
  redeemReward(orderId: number, rewardId: number, actorId: number | null = null): Order {
    return transaction(this.db, () => {
      const o = this.assertActive(orderId);
      let customerId = o.customerId;
      if (!customerId && o.billId) {
        const bill = this.db.prepare("SELECT customer_id FROM table_bills WHERE id = ?").get(o.billId) as Row;
        customerId = bill.customer_id;
      }
      if (!customerId) throw new AppError("Identifique o cliente no pedido (ou na conta da mesa) para resgatar o prêmio");
      const reward = this.deps.loyalty.assertRedeemable(rewardId, customerId);
      const itemId = this.insertItem(orderId, {
        productId: reward.productId,
        quantity: 1,
        notes: "Prêmio fidelidade",
        choices: [],
      });
      this.db.prepare("UPDATE order_items SET unit_price_cents = 0 WHERE id = ?").run(itemId);
      this.deps.loyalty.markRedeemed(rewardId, orderId, itemId);
      this.reapplyCoupon(orderId, actorId);
      this.recalcStatus(orderId);
      return this.get(orderId);
    });
  }

  /**
   * Cancela o pedido e todos os seus itens. Insumos já usados NÃO voltam ao
   * estoque. Na mesa, cancelar um pedido não libera a mesa.
   */
  cancel(
    orderId: number,
    input: z.input<typeof cancelSchema>,
    actorId: number | null = null,
    /** Pedido do cliente recusado (QR da mesa ou site; manual ou automático), para a trilha. */
    opts: { rejected?: "qr" | "site"; automatic?: boolean } = {},
  ): Order {
    const { reason } = cancelSchema.parse(input);
    return transaction(this.db, () => {
      const before = this.assertActive(orderId);
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE order_items SET status = 'cancelado', cancel_reason = ?, canceled_at = ?
           WHERE order_id = ? AND status != 'cancelado'`,
        )
        .run(reason, now, orderId);
      this.db
        .prepare("UPDATE orders SET status = 'cancelado', cancel_reason = ?, closed_at = ?, updated_at = ? WHERE id = ?")
        .run(reason, now, now, orderId);
      this.deps.loyalty.releaseByOrder(orderId);
      this.deps.audit.record({
        userId: actorId,
        action: "pedido.cancelar",
        entity: "pedido",
        entityId: orderId,
        details: {
          previousStatus: before.status,
          ...(opts.rejected === "qr" ? { rejectedQr: true } : {}),
          ...(opts.rejected === "site" ? { rejectedSite: true } : {}),
          ...(opts.automatic ? { automatic: true } : {}),
        },
      });
      return this.get(orderId);
    });
  }

  // -------------------------------------------------------------------------
  // Pedido pelo QR code da mesa (cliente, sem login)
  // -------------------------------------------------------------------------

  /**
   * Cliente pede pelo QR code: o pedido entra na conta da mesa (abre uma se for o primeiro),
   * mas NÃO vai para a cozinha: espera o garçom confirmar (`send`) ou recusar
   * (`rejectCustomerOrder`). O estoque só baixa quando o garçom envia.
   */
  createFromCustomer(tableId: number, input: z.input<typeof customerOrderSchema>): CustomerOrderView {
    const d = customerOrderSchema.parse(input);
    const units = d.items.reduce((s, i) => s + i.quantity, 0);
    if (units > MAX_CUSTOMER_ORDER_UNITS) {
      throw new AppError(`Um pedido pode ter até ${MAX_CUSTOMER_ORDER_UNITS} itens; chame o garçom para pedidos maiores`);
    }
    return transaction(this.db, () => {
      const table = this.deps.tables.get(tableId);
      const billId = table.openBillId;
      // Mesa reservada e sem conta: os clientes da reserva ainda não chegaram (ou é uma foto
      // antiga do QR). O garçom abre a conta quando eles sentarem.
      if (!billId && table.status === "reservada") {
        throw new ConflictError("Esta mesa está reservada. Chame o garçom, por favor.");
      }
      if (billId && this.waitingCustomerOrders(billId) >= MAX_WAITING_CUSTOMER_ORDERS) {
        throw new AppError(
          `Já há ${MAX_WAITING_CUSTOMER_ORDERS} pedidos desta mesa esperando o garçom; aguarde a confirmação`,
          429,
        );
      }
      const order = this.create(
        { type: "mesa", tableId, customerName: d.customerName || undefined, notes: d.notes || undefined, items: d.items },
        null,
        "cliente",
      );
      return toCustomerView(order);
    });
  }

  /**
   * Pedidos do QR code desta mesa, para o cliente acompanhar (só os ids que ele fez). Só os da
   * conta aberta agora e os recusados nas últimas 2 h que deixaram a conta vazia (cancelada):
   * quem tem o código não vê o que os clientes de visitas anteriores pediram.
   */
  customerOrders(tableId: number, ids: number[]): CustomerOrderView[] {
    const wanted = [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0).slice(0, 20);
    if (!wanted.length) return [];
    const billId = this.deps.tables.get(tableId).openBillId ?? -1;
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id FROM orders
         WHERE table_id = ? AND source = 'cliente' AND id IN (${wanted.map(() => "?").join(",")})
           AND (bill_id = ? OR (status = 'cancelado' AND closed_at >= ?
                AND bill_id IN (SELECT id FROM table_bills WHERE status = 'cancelada')))
         ORDER BY id`,
      )
      .all(tableId, ...wanted, billId, recent) as { id: number }[];
    return rows.map((r) => toCustomerView(this.get(r.id)));
  }

  /**
   * Garçom recusa um pedido do QR code que ainda não foi para a cozinha (pedido de
   * brincadeira, mesa errada...). Se foi o QR que abriu a conta e ela ficou vazia, a conta é
   * cancelada e a mesa volta a ficar livre.
   */
  rejectCustomerOrder(
    orderId: number,
    input: z.input<typeof cancelSchema>,
    actorId: number | null = null,
    /** Recusa automática do pedido do site parado (vai como `automatic` na trilha). */
    opts: { automatic?: boolean } = {},
  ): Order {
    return transaction(this.db, () => {
      const o = this.assertActive(orderId);
      if (o.source !== "cliente") throw new ConflictError("Só pedidos feitos pelo cliente (QR ou site) podem ser recusados");
      if (wasAccepted(o)) {
        throw new ConflictError("Este pedido já foi enviado à cozinha; para cancelar, chame o gerente");
      }
      const canceled = this.cancel(orderId, input, actorId, { rejected: o.type === "mesa" ? "qr" : "site", automatic: opts.automatic });
      if (o.billId) this.cancelBillOpenedByQr(o.billId);
      return canceled;
    });
  }

  /** Pedidos do QR code na conta ainda esperando o garçom (nenhum item enviado). */
  private waitingCustomerOrders(billId: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM orders o
         WHERE o.bill_id = ? AND o.source = 'cliente' AND o.status = 'aberto' AND ${NOT_ACCEPTED_SQL}
           AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.status = 'pendente')`,
      )
      .get(billId) as { n: number };
    return row.n;
  }

  /**
   * Conta que só o QR abriu (ninguém da equipe abriu, sem cliente, comanda ou mesa juntada) e
   * que ficou sem nenhum pedido válido nem pagamento: cancela e libera a mesa. Conta aberta
   * pela equipe nunca é cancelada aqui: o garçom pode ter gente sentada esperando.
   */
  private cancelBillOpenedByQr(billId: number): void {
    const row = this.db
      .prepare(
        `SELECT b.table_id,
                (SELECT COUNT(*) FROM orders WHERE bill_id = b.id AND status != 'cancelado')
              + (SELECT COUNT(*) FROM receivables WHERE bill_id = b.id AND status != 'cancelada')
              + (SELECT COUNT(*) FROM bill_tabs WHERE bill_id = b.id)
              + (SELECT COUNT(*) FROM bill_tables WHERE bill_id = b.id) AS busy
         FROM table_bills b
         WHERE b.id = ? AND b.status = 'aberta' AND b.opened_by IS NULL AND b.customer_id IS NULL
           AND b.customer_name IS NULL AND b.notes IS NULL AND b.discount_cents = 0
           AND b.service_fee_percent = 10 -- 10 = padrão da coluna: a equipe não mexeu na taxa
        `,
      )
      .get(billId) as { table_id: number; busy: number } | undefined;
    if (!row || row.busy > 0) return;
    this.db.prepare("UPDATE table_bills SET status = 'cancelada', closed_at = ? WHERE id = ?").run(nowIso(), billId);
    this.deps.tables.writeStatus(row.table_id, "livre");
  }

  /** Uso interno (conta da mesa): marca um pedido como pago/fechado. */
  markClosed(orderId: number, closedAt: string): void {
    this.db.prepare("UPDATE orders SET status = 'fechado', closed_at = ?, updated_at = ? WHERE id = ?").run(closedAt, closedAt, orderId);
  }

  /** Uso interno (conta da mesa): pedido vazio vira cancelado ao fechar a conta. */
  markCanceled(orderId: number, reason: string, at: string): void {
    this.db
      .prepare("UPDATE orders SET status = 'cancelado', cancel_reason = ?, closed_at = ?, updated_at = ? WHERE id = ?")
      .run(reason, at, at, orderId);
  }

  // -------------------------------------------------------------------------
  // Cozinha: fila e comandas
  // -------------------------------------------------------------------------

  /** Fila da cozinha: itens enviados e ainda não entregues, do mais antigo ao mais novo. */
  kitchenQueue(input: { sector?: string; includeReady?: boolean | string } = {}): KitchenEntry[] {
    const f = kitchenFiltersSchema.parse(input);
    const statuses = f.includeReady ? ["na_fila", "em_preparo", "pronto"] : ["na_fila", "em_preparo"];
    const params: string[] = [...statuses];
    let sectorFilter = "";
    if (f.sector) {
      sectorFilter = "AND p.sector = ?";
      params.push(f.sector);
    }
    const rows = this.db
      .prepare(
        `SELECT oi.*, p.name AS product_name, p.sector, o.type AS order_type, o.customer_name,
                o.notes AS order_notes, t.number AS table_number, cp.name AS combo_name
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN products p ON p.id = oi.product_id
         LEFT JOIN tables t ON t.id = o.table_id
         LEFT JOIN order_items parent ON parent.id = oi.parent_item_id
         LEFT JOIN products cp ON cp.id = parent.product_id
         WHERE oi.status IN (${statuses.map(() => "?").join(",")}) AND o.status != 'cancelado'
           AND NOT EXISTS (SELECT 1 FROM order_items c WHERE c.parent_item_id = oi.id)
           ${sectorFilter}
         ORDER BY oi.sent_at, oi.id`,
      )
      .all(...params) as Row[];
    return rows.map((r) => {
      const statusSince = r[STATUS_TIME_COLUMN[r.status as ItemStatus]!] ?? r.sent_at;
      return {
        itemId: r.id,
        orderId: r.order_id,
        orderType: r.order_type,
        tableNumber: r.table_number ?? null,
        customerName: r.customer_name,
        productName: r.product_name,
        comboName: r.combo_name ?? null,
        quantity: r.quantity,
        notes: r.notes,
        orderNotes: r.order_notes ?? null,
        sector: r.sector,
        status: r.status,
        sendBatch: r.send_batch,
        sentAt: r.sent_at,
        statusSince,
        minutesSinceSent: minutesBetween(r.sent_at),
        minutesInStatus: minutesBetween(statusSince),
      };
    });
  }

  /**
   * Comandas de um envio, uma por setor (cozinha, bar...), em texto para
   * impressora térmica. Sem `batch`, usa o último envio do pedido.
   */
  tickets(orderId: number, batch?: number): Ticket[] {
    const order = this.db
      .prepare(
        `SELECT o.*, t.number AS table_number, u.name AS waiter_name FROM orders o
         LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN users u ON u.id = o.created_by WHERE o.id = ?`,
      )
      .get(orderId) as Row | undefined;
    if (!order) throw new NotFoundError("Pedido", orderId);
    const sendBatch =
      batch ??
      ((this.db.prepare("SELECT MAX(send_batch) AS b FROM order_items WHERE order_id = ?").get(orderId) as Row).b as
        | number
        | null);
    if (!sendBatch) throw new AppError("Este pedido ainda não foi enviado à cozinha");

    const items = this.db
      .prepare(
        `SELECT oi.*, p.name AS product_name, p.sector, cp.name AS combo_name FROM order_items oi
         JOIN products p ON p.id = oi.product_id
         LEFT JOIN order_items parent ON parent.id = oi.parent_item_id
         LEFT JOIN products cp ON cp.id = parent.product_id
         WHERE oi.order_id = ? AND oi.send_batch = ?
           AND NOT EXISTS (SELECT 1 FROM order_items c WHERE c.parent_item_id = oi.id)
         ORDER BY oi.id`,
      )
      .all(orderId, sendBatch) as Row[];
    if (!items.length) throw new NotFoundError("Envio", sendBatch);

    const bySector = new Map<string, Row[]>();
    for (const i of items) bySector.set(i.sector, [...(bySector.get(i.sector) ?? []), i]);

    const sentAt = items[0]!.sent_at as string;
    const where =
      order.type === "mesa"
        ? `MESA ${order.table_number}`
        : order.type === "delivery"
          ? "DELIVERY"
          : "BALCAO";
    return [...bySector.entries()].map(([sector, rows]) => {
      const lines = [
        "=".repeat(TICKET_WIDTH),
        center(`MASSA DE FORNO - ${sector.toUpperCase()}`),
        "=".repeat(TICKET_WIDTH),
        spread(`Pedido #${orderId}  ${where}`, `Envio ${sendBatch}`),
        spread(formatLocalDateTime(sentAt), order.waiter_name ? `Atend.: ${order.waiter_name}` : ""),
      ];
      if (order.customer_name) lines.push(`Cliente: ${order.customer_name}`);
      lines.push("-".repeat(TICKET_WIDTH));
      for (const r of rows) {
        lines.push(...wrap(`${r.quantity}x ${r.product_name}`));
        if (r.combo_name) lines.push(`   (combo: ${r.combo_name})`);
        if (r.status === "cancelado") lines.push("   *** CANCELADO ***");
        if (r.notes) lines.push(...wrap(`   >> ${r.notes}`));
      }
      if (order.notes) {
        lines.push("-".repeat(TICKET_WIDTH));
        lines.push(...wrap(`Obs.: ${order.notes}`));
      }
      lines.push("=".repeat(TICKET_WIDTH));
      return { orderId, sendBatch, sector, text: lines.join("\n") + "\n" };
    });
  }

  // -------------------------------------------------------------------------
  // Auxiliares
  // -------------------------------------------------------------------------

  /** Insere um item; se for combo, valida as escolhas e cria os itens filhos. */
  private insertItem(orderId: number, item: z.infer<typeof orderItemSchema>): number {
    const product = this.deps.products.get(item.productId);
    if (!product.active) throw new AppError(`Produto "${product.name}" está fora do cardápio`);
    if (product.kind === "simples" && item.choices.length) {
      throw new AppError(`"${product.name}" não é combo; não tem escolhas`);
    }

    let unitPrice = product.priceCents;
    const children: { productId: number; groupId: number; quantity: number; notes: string | null }[] = [];
    if (product.kind === "combo") {
      for (const group of product.comboGroups) {
        const chosen = item.choices.filter((c) => c.groupId === group.id);
        if (chosen.length !== group.chooseQuantity) {
          throw new AppError(
            `Combo "${product.name}": escolha ${group.chooseQuantity} opção(ões) em "${group.name}" (veio ${chosen.length})`,
          );
        }
        for (const c of chosen) {
          const option = group.options.find((o) => o.productId === c.productId);
          if (!option) throw new AppError(`Produto ${c.productId} não é opção de "${group.name}" no combo "${product.name}"`);
          const chosenProduct = this.deps.products.get(c.productId);
          if (!chosenProduct.active) throw new AppError(`Produto "${chosenProduct.name}" está fora do cardápio`);
          unitPrice += option.extraPriceCents;
          // A observação da escolha vale para ela; sem ela, vale a observação do combo.
          const notes = c.notes ?? item.notes ?? null;
          const same = children.find((x) => x.productId === c.productId && x.groupId === group.id && x.notes === notes);
          if (same) same.quantity += item.quantity;
          else children.push({ productId: c.productId, groupId: group.id, quantity: item.quantity, notes });
        }
      }
      const known = new Set(product.comboGroups.map((g) => g.id));
      const unknown = item.choices.find((c) => !known.has(c.groupId));
      if (unknown) throw new AppError(`Grupo ${unknown.groupId} não pertence ao combo "${product.name}"`);
    }

    const now = nowIso();
    const insert = this.db.prepare(
      `INSERT INTO order_items (order_id, product_id, parent_item_id, combo_group_id, quantity, unit_price_cents, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const parentId = Number(
      insert.run(orderId, product.id, null, null, item.quantity, unitPrice, item.notes ?? null, now).lastInsertRowid,
    );
    for (const c of children) {
      insert.run(orderId, c.productId, parentId, c.groupId, c.quantity, 0, c.notes, now);
    }
    return parentId;
  }

  /** Envia itens pendentes (folhas) para a fila; devolve o nº do envio, ou null se não havia nada. */
  private sendPending(orderId: number): number | null {
    const pending = this.leafRows(orderId).filter((i) => i.status === "pendente");
    if (!pending.length) return null;
    const { b } = this.db
      .prepare("SELECT COALESCE(MAX(send_batch), 0) + 1 AS b FROM order_items WHERE order_id = ?")
      .get(orderId) as Row;
    const now = nowIso();
    const parents = new Set<number>();
    for (const i of pending) {
      this.consumeItem(orderId, i.id, i.product_id, i.quantity);
      this.db.prepare("UPDATE order_items SET status = 'na_fila', sent_at = ?, send_batch = ? WHERE id = ?").run(now, b, i.id);
      if (i.parent_item_id) parents.add(i.parent_item_id);
    }
    for (const p of parents) {
      this.db.prepare("UPDATE order_items SET send_batch = ?, sent_at = ? WHERE id = ?").run(b, now, p);
    }
    return b;
  }

  private consumeItem(orderId: number, itemId: number, productId: number, quantity: number): void {
    for (const r of this.deps.products.getRecipe(productId)) {
      this.deps.ingredients.consume(r.ingredientId, r.quantity * quantity, orderId);
    }
    this.db.prepare("UPDATE order_items SET stock_consumed = 1 WHERE id = ?").run(itemId);
  }

  private setItemStatus(itemId: number, status: ItemStatus): void {
    const column = STATUS_TIME_COLUMN[status];
    this.db.prepare(`UPDATE order_items SET status = ?${column ? `, ${column} = ?` : ""} WHERE id = ?`).run(
      ...(column ? [status, nowIso(), itemId] : [status, itemId]),
    );
  }

  /**
   * Recalcula o status dos combos (a partir das escolhas) e do pedido (a partir
   * dos itens). Pedido fechado/cancelado não muda. Se todos os itens foram
   * cancelados, o pedido também é cancelado.
   */
  /**
   * Pedido do site com cupom: quando a equipe põe ou tira itens, o desconto acompanha os itens,
   * com as condições do cupom de quando o cliente pediu (guardadas no pedido). Abaixo do mínimo
   * o desconto fica 0, mas o cupom continua no pedido e volta a valer se o subtotal subir.
   * Desconto dado pela gestão à mão tira o cupom do pedido (ver `update`/`close`).
   */
  private reapplyCoupon(orderId: number, actorId: number | null = null): void {
    const o = this.db
      .prepare(
        `SELECT discount_cents, coupon_kind, coupon_value, coupon_min_cents FROM orders
         WHERE id = ? AND coupon_id IS NOT NULL AND coupon_kind IS NOT NULL AND status NOT IN ('fechado','cancelado')`,
      )
      .get(orderId) as Row | undefined;
    if (!o) return;
    const { subtotal } = this.db
      .prepare(
        `SELECT COALESCE(SUM(quantity * unit_price_cents), 0) AS subtotal FROM order_items
         WHERE order_id = ? AND parent_item_id IS NULL AND status != 'cancelado'`,
      )
      .get(orderId) as { subtotal: number };
    const next = subtotal < (o.coupon_min_cents ?? 0) ? 0 : couponDiscountCents(o.coupon_kind, o.coupon_value, subtotal);
    if (next === o.discount_cents) return;
    this.db.prepare("UPDATE orders SET discount_cents = ? WHERE id = ?").run(next, orderId);
    this.recordDiscount(orderId, o.discount_cents, next, actorId);
  }

  private recalcStatus(orderId: number): void {
    const parents = this.db
      .prepare("SELECT DISTINCT parent_item_id AS id FROM order_items WHERE order_id = ? AND parent_item_id IS NOT NULL")
      .all(orderId) as Row[];
    for (const { id } of parents) {
      const children = (this.db.prepare("SELECT status FROM order_items WHERE parent_item_id = ?").all(id) as Row[]).map(
        (c) => c.status as ItemStatus,
      );
      this.db.prepare("UPDATE order_items SET status = ? WHERE id = ?").run(comboStatus(children), id);
    }

    const order = this.db.prepare("SELECT status FROM orders WHERE id = ?").get(orderId) as Row;
    if (FINAL_STATUSES.includes(order.status)) return;
    const leaves = this.leafRows(orderId);
    const valid = leaves.filter((i) => i.status !== "cancelado");
    if (leaves.length && !valid.length) {
      const now = nowIso();
      this.db
        .prepare("UPDATE orders SET status = 'cancelado', cancel_reason = 'Todos os itens cancelados', closed_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, orderId);
      return;
    }
    const status = deriveOrderStatus(valid.map((i) => i.status as ItemStatus));
    this.db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), orderId);
  }

  /** Itens "folha": os que a cozinha prepara (itens simples e as escolhas de combos). */
  private leafRows(orderId: number): Row[] {
    return this.db
      .prepare(
        `SELECT * FROM order_items oi WHERE order_id = ?
         AND NOT EXISTS (SELECT 1 FROM order_items c WHERE c.parent_item_id = oi.id) ORDER BY id`,
      )
      .all(orderId) as Row[];
  }

  private hasChildren(itemId: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM order_items WHERE parent_item_id = ? LIMIT 1").get(itemId);
  }

  private getItemRow(orderId: number, itemId: number): Row {
    const row = this.db.prepare("SELECT * FROM order_items WHERE id = ? AND order_id = ?").get(itemId, orderId) as Row | undefined;
    if (!row) throw new NotFoundError("Item", itemId);
    return row;
  }

  private assertTabOfBill(tabId: number, billId: number): void {
    const tab = this.db.prepare("SELECT bill_id FROM bill_tabs WHERE id = ?").get(tabId) as Row | undefined;
    if (!tab) throw new NotFoundError("Comanda", tabId);
    if (tab.bill_id !== billId) throw new AppError(`A comanda ${tabId} não é da conta desta mesa`);
  }

  private assertActive(id: number): Order {
    const o = this.get(id);
    if (FINAL_STATUSES.includes(o.status)) throw new ConflictError(`Pedido #${id} já está "${o.status}"`);
    return o;
  }

  /** Cozinha pode continuar preparando um pedido já pago (balcão), mas não um cancelado. */
  private assertNotCanceled(id: number): Order {
    const o = this.get(id);
    if (o.status === "cancelado") throw new ConflictError(`Pedido #${id} já está "cancelado"`);
    return o;
  }

  private toOrder(
    r: Row,
    rows: Row[] = this.db.prepare(`${ITEM_SELECT} WHERE oi.order_id = ? ORDER BY oi.id`).all(r.id) as Row[],
  ): Order {
    const childrenOf = new Map<number, Row[]>();
    for (const row of rows) {
      if (row.parent_item_id) childrenOf.set(row.parent_item_id, [...(childrenOf.get(row.parent_item_id) ?? []), row]);
    }
    const items = rows.filter((row) => !row.parent_item_id).map((row) => toItem(row, childrenOf.get(row.id) ?? []));

    const subtotalCents = items.reduce((s, i) => s + i.totalCents, 0);
    const serviceFeeCents = Math.round((subtotalCents * r.service_fee_percent) / 100);
    const totals: OrderTotals = {
      subtotalCents,
      serviceFeeCents,
      deliveryFeeCents: r.delivery_fee_cents,
      discountCents: r.discount_cents,
      tipCents: r.tip_cents ?? 0,
      totalCents: subtotalCents + serviceFeeCents + r.delivery_fee_cents - r.discount_cents + (r.tip_cents ?? 0),
    };
    const online: OnlineOrderInfo | null = r.source === "cliente" && r.type !== "mesa"
      ? {
          paymentPreference: r.payment_preference,
          changeForCents: r.change_for_cents,
          couponCode: r.coupon_id
            ? ((this.db.prepare("SELECT code FROM coupons WHERE id = ?").get(r.coupon_id) as { code: string } | undefined)?.code ?? null)
            : null,
        }
      : null;
    return {
      id: r.id,
      type: r.type,
      status: r.status,
      tableId: r.table_id,
      billId: r.bill_id,
      tabId: r.tab_id,
      customerId: r.customer_id,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      deliveryAddress: r.delivery_address,
      serviceFeePercent: r.service_fee_percent,
      notes: r.notes,
      cancelReason: r.cancel_reason,
      source: r.source,
      createdBy: r.created_by,
      createdByName: r.created_by
        ? ((this.db.prepare("SELECT name FROM users WHERE id = ?").get(r.created_by) as { name: string } | undefined)?.name ?? null)
        : null,
      items,
      totals,
      online,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      closedAt: r.closed_at,
    };
  }
}

const ITEM_SELECT = `SELECT oi.*, p.name AS product_name, p.sector, g.name AS group_name FROM order_items oi
  JOIN products p ON p.id = oi.product_id
  LEFT JOIN combo_groups g ON g.id = oi.combo_group_id`;

// ---------------------------------------------------------------------------
// Funções puras (sem banco) — fáceis de testar e entender
// ---------------------------------------------------------------------------

/**
 * A loja já aceitou o pedido? Sim se algum item (ou escolha de combo) já foi à cozinha, mesmo que
 * tenha sido cancelado depois (troca de prato). Regra única para a caixa de "para confirmar", a
 * recusa (manual ou automática), os limites de pedidos esperando e o que o cliente vê.
 */
export function wasAccepted(o: Order): boolean {
  return o.items.some((i) => i.times.sentAt !== null || i.children.some((c) => c.times.sentAt !== null));
}

/** O mesmo que `!wasAccepted`, em SQL, para o pedido `o`. */
export const NOT_ACCEPTED_SQL = `NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id
  AND (i.sent_at IS NOT NULL OR i.status NOT IN ('pendente','cancelado')))`;

/** O pedido como o cliente do QR code vê: nomes, quantidades, total e uma situação simples. */
export function toCustomerView(o: Order): CustomerOrderView {
  const items = o.items.filter((i) => i.status !== "cancelado");
  let status: CustomerOrderStatus;
  if (o.status === "cancelado") status = "recusado";
  else if (o.status === "fechado") status = "fechado";
  // Aceito e com um prato novo ainda pendente (troca): para o cliente segue "na cozinha".
  else if (!wasAccepted(o)) status = "aguardando";
  else if (o.status === "pronto" || o.status === "entregue") status = o.status;
  else status = "na_cozinha";
  return {
    id: o.id,
    status,
    items: items.map((i) => ({
      name: i.productName,
      quantity: i.quantity,
      choices: i.children.filter((c) => c.status !== "cancelado").map((c) => c.productName),
      notes: i.notes,
    })),
    totalCents: o.totals.totalCents,
    createdAt: o.createdAt,
  };
}

/** Status do pedido a partir dos status dos itens válidos (não cancelados). */
export function deriveOrderStatus(statuses: ItemStatus[]): OrderStatus {
  if (!statuses.length || statuses.includes("pendente")) return "aberto";
  if (statuses.some((s) => s === "na_fila" || s === "em_preparo")) return "em_preparo";
  if (statuses.includes("pronto")) return "pronto";
  return "entregue";
}

/** Combo: o status é o da escolha mais "atrasada" (ignorando as canceladas). */
export function comboStatus(children: ItemStatus[]): ItemStatus {
  const valid = children.filter((c) => c !== "cancelado");
  if (!valid.length) return "cancelado";
  return ITEM_FLOW[Math.min(...valid.map((c) => ITEM_FLOW.indexOf(c)))]!;
}

function toItem(row: Row, childRows: Row[]): OrderItem {
  const children = childRows.map((c) => toItem(c, []));
  const status: ItemStatus = row.status;
  const span = (a: string | null, b: string | null) => (a && b ? minutesBetween(a, b) : null);
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    sector: row.sector,
    quantity: row.quantity,
    unitPriceCents: row.unit_price_cents,
    totalCents: status === "cancelado" ? 0 : row.quantity * row.unit_price_cents,
    notes: row.notes,
    status,
    sendBatch: row.send_batch,
    stockConsumed: row.stock_consumed === 1,
    cancelReason: row.cancel_reason,
    parentItemId: row.parent_item_id,
    comboGroupName: row.group_name ?? null,
    children,
    times: {
      createdAt: row.created_at,
      sentAt: row.sent_at,
      startedAt: row.started_at,
      readyAt: row.ready_at,
      deliveredAt: row.delivered_at,
      canceledAt: row.canceled_at,
      queueMinutes: span(row.sent_at, row.started_at),
      prepMinutes: span(row.started_at, row.ready_at),
      waitDeliveryMinutes: span(row.ready_at, row.delivered_at),
      totalMinutes: span(row.sent_at, row.delivered_at),
    },
  };
}

function center(text: string): string {
  const pad = Math.max(0, Math.floor((TICKET_WIDTH - text.length) / 2));
  return " ".repeat(pad) + text;
}

/** Texto à esquerda e à direita na mesma linha. */
function spread(left: string, right: string): string {
  const space = TICKET_WIDTH - left.length - right.length;
  return space >= 1 ? left + " ".repeat(space) + right : `${left}\n${right}`;
}

/** Quebra linhas longas na largura da comanda, mantendo o recuo inicial. */
export function wrap(text: string, width = TICKET_WIDTH): string[] {
  const indent = text.match(/^ */)![0];
  const lines: string[] = [];
  let line = indent;
  for (const word of text.trim().split(/ +/)) {
    if (line.trim() && line.length + 1 + word.length > width) {
      lines.push(line);
      line = indent + "  " + word;
    } else {
      line = line.trim() ? `${line} ${word}` : line + word;
    }
  }
  if (line.trim()) lines.push(line);
  return lines;
}

/** Garçom, caixa e cozinha: veem só os pedidos do dia (ver `list`/`get`). Sem perfil = uso interno. */
export function isRestrictedRole(role?: Role): boolean {
  return role !== undefined && !ADMIN.includes(role);
}

/**
 * Conta de mesa "do dia" (o que garçom e caixa enxergam em /bills): aberta ou aberta hoje
 * ou fechada hoje (data local, fuso do restaurante; a conta das 22h paga à 0h30 continua
 * visível para reimprimir). `row` precisa de `status`, `opened_at` e `closed_at`.
 */
export function isCurrentBill(row: Row, day: string): boolean {
  return (
    row.status === "aberta" ||
    localParts(row.opened_at).date === day ||
    (row.closed_at != null && localParts(row.closed_at).date === day)
  );
}

/** Pedido "do dia": ainda ativo, criado hoje ou fechado hoje (data local, fuso do restaurante). */
function isCurrentOrder(row: Row, day: string): boolean {
  return (
    !["fechado", "cancelado"].includes(row.status) ||
    localParts(row.created_at).date === day ||
    (row.closed_at != null && localParts(row.closed_at).date === day)
  );
}
