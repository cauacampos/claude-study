import { z } from "zod";
import type { LoyaltyReward, LoyaltyService } from "../loyalty/loyalty.service.js";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, NotFoundError } from "../../shared/errors.js";
import { formatLocalDateTime, nowIso, today } from "../../shared/dates.js";
import { cents, dateOnly } from "../../shared/validation.js";
import type { TablesService } from "../tables/tables.service.js";
import type { AuditService } from "../audit/audit.service.js";
import {
  ORDER_LIMITS,
  isCurrentBill,
  isRestrictedRole,
  type Order,
  type OrdersService,
} from "../orders/orders.service.js";
import type { AuthUser, Role } from "../../shared/auth.js";
import type { CustomersService } from "../customers/customers.service.js";
import {
  paymentsSchema,
  type PaymentInput,
  type Receivable,
  type ReceivablesService,
} from "../receivables/receivables.service.js";

/**
 * CONTA DA MESA
 *
 * Quando os clientes sentam, a mesa ganha uma conta (aberta pelo primeiro
 * pedido ou manualmente em POST /tables/:id/open). Todos os pedidos feitos
 * na mesa entram nessa conta. Um pedido "entregue" está concluído, mas a mesa
 * continua ocupada: os clientes podem pedir mais.
 *
 * - Comandas individuais (tabs): a conta pode ser separada por pessoa; cada
 *   pedido pode ir para uma comanda. Cada comanda pode ser paga sozinha.
 * - Pagamento parcial: qualquer parte pode ser paga antes (POST /bills/:id/pay).
 * - A mesa só é liberada quando a conta é FECHADA (POST /bills/:id/close),
 *   com tudo pago e todos os pedidos entregues.
 * - Juntar mesas: a conta pode ocupar várias mesas (bill_tables) ou absorver a
 *   conta de outra mesa. Também dá para transferir a conta de mesa, separar
 *   uma mesa juntada e mover pedidos para outra mesa.
 */

export const BILL_STATUSES = ["aberta", "paga", "cancelada", "unida"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

const RECEIPT_WIDTH = 42;

export const openBillSchema = z.object({
  customerId: z.number().int().positive().optional(),
  customerName: z.string().trim().max(ORDER_LIMITS.customerName).optional(),
  notes: z.string().trim().max(ORDER_LIMITS.orderNotes).optional(),
});

export const updateBillSchema = z.object({
  customerId: z.number().int().positive().nullable().optional(),
  customerName: z.string().trim().max(ORDER_LIMITS.customerName).nullable().optional(),
  serviceFeePercent: z.number().min(0).max(100).optional(), // cliente pode recusar os 10%
  discountCents: cents.optional(),
  notes: z.string().trim().max(ORDER_LIMITS.orderNotes).nullable().optional(),
});

export const addTabSchema = z.object({
  label: z.string().trim().min(1).max(40), // ex.: "João"
  customerId: z.number().int().positive().optional(),
});

export const payBillSchema = z.object({
  /** Paga só a comanda informada; sem ela, abate da conta como um todo. */
  tabId: z.number().int().positive().optional(),
  payments: paymentsSchema.min(1, "Informe ao menos uma forma de pagamento"),
});

export const closeBillSchema = z.object({
  discountCents: cents.optional(),
  // Pagamentos do que ainda falta. Vazio quando já está tudo pago (ou não há nada a pagar).
  payments: paymentsSchema.default([]),
});

export const joinTableSchema = z.object({ tableId: z.number().int().positive() });
export const transferSchema = z.object({ toTableId: z.number().int().positive() });
export const moveOrdersSchema = z.object({
  orderIds: z.array(z.number().int().positive()).min(1),
  toTableId: z.number().int().positive(),
});

export const billFiltersSchema = z.object({
  status: z.enum(BILL_STATUSES).optional(),
  tableId: z.coerce.number().int().positive().optional(),
  date: dateOnly.optional(), // dia de abertura (YYYY-MM-DD, UTC)
});

export interface BillTotals {
  /** Soma dos itens dos pedidos válidos (cancelados não entram). */
  subtotalCents: number;
  serviceFeeCents: number;
  discountCents: number;
  totalCents: number;
  /** Já pago (pagamentos parciais e de comandas). */
  paidCents: number;
  remainingCents: number;
}

/** Parte da conta: uma comanda individual ou a parte "geral" (pedidos sem comanda). */
export interface BillPart {
  tabId: number | null;
  label: string;
  customerId: number | null;
  orderIds: number[];
  subtotalCents: number;
  serviceFeeCents: number;
  totalCents: number;
  paidCents: number;
  remainingCents: number;
}

export interface Bill {
  id: number;
  tableId: number;
  tableNumber: number;
  /** Todas as mesas da conta: a principal e as juntadas. */
  tables: { id: number; number: number; main: boolean }[];
  status: BillStatus;
  mergedIntoBillId: number | null;
  customerId: number | null;
  customerName: string | null;
  serviceFeePercent: number;
  notes: string | null;
  openedBy: number | null;
  orders: Order[];
  /** Pedidos com itens ainda não entregues (impedem o fechamento). */
  pendingOrderIds: number[];
  /** Comandas individuais (e a parte geral, se houver pedidos sem comanda). */
  parts: BillPart[];
  totals: BillTotals;
  openedAt: string;
  closedAt: string | null;
}

type Row = Record<string, any>;

export class BillsService {
  constructor(
    private readonly db: Database,
    private readonly deps: {
      tables: TablesService;
      orders: OrdersService;
      receivables: ReceivablesService;
      customers: CustomersService;
      loyalty: LoyaltyService;
      audit: AuditService;
    },
  ) {}

  /** Trilha: desconto da conta mudou (quem, de quanto para quanto). */
  private recordDiscount(billId: number, fromCents: number, toCents: number | undefined, actorId: number | null): void {
    if (toCents === undefined || toCents === fromCents) return;
    this.deps.audit.record({ userId: actorId, action: "desconto.conta", entity: "conta", entityId: billId, details: { fromCents, toCents } });
  }

  /**
   * Lista de contas. `role` = perfil de quem pede: garçom e caixa (quem não é gestão) só
   * recebem contas abertas ou abertas hoje (fuso do restaurante), não o histórico com nomes
   * de clientes; os demais filtros valem por cima disso. Os pedidos de cada conta vêm com o
   * mesmo perfil (`orders.list` + `viewFor`). Sem `role` (uso interno, relatórios): sem corte.
   */
  list(input: z.input<typeof billFiltersSchema> = {}, role?: Role): Bill[] {
    const f = billFiltersSchema.parse(input);
    const where: string[] = [];
    const params: (string | number)[] = [];
    const cut = isRestrictedRole(role);
    if (cut) {
      // Corte grosso no banco (48 h); o "hoje" no fuso local é conferido abaixo.
      where.push("(b.status = 'aberta' OR b.opened_at >= ? OR b.closed_at >= ?)");
      const since = new Date(Date.now() - 48 * 3600_000).toISOString();
      params.push(since, since);
    }
    if (f.status) {
      where.push("b.status = ?");
      params.push(f.status);
    }
    if (f.tableId) {
      where.push("(b.table_id = ? OR EXISTS (SELECT 1 FROM bill_tables bt WHERE bt.bill_id = b.id AND bt.table_id = ?))");
      params.push(f.tableId, f.tableId);
    }
    if (f.date) {
      where.push("substr(b.opened_at, 1, 10) = ?");
      params.push(f.date);
    }
    const rows = this.db
      .prepare(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY b.id DESC`)
      .all(...params) as Row[];
    const day = today();
    return (cut ? rows.filter((r) => isCurrentBill(r, day)) : rows).map((r) => this.toBill(r, role));
  }

  /**
   * Conta pelo id. Com `role` de quem não é gestão: só conta aberta ou aberta hoje; fora
   * disso, 404 (como se não existisse). Sem `role` (uso interno): qualquer uma.
   */
  get(id: number, role?: Role): Bill {
    const row = this.db.prepare(`${SELECT} WHERE b.id = ?`).get(id) as Row | undefined;
    if (!row || (isRestrictedRole(role) && !isCurrentBill(row, today()))) throw new NotFoundError("Conta", id);
    return this.toBill(row, role);
  }

  /**
   * Valores e pedidos de várias contas de uma vez, para os relatórios (uso interno, sem corte por
   * perfil): poucas consultas para o período inteiro, em vez de várias por conta.
   */
  getSales(ids: number[]) {
    const list = JSON.stringify(ids);
    const orderIds = this.db.prepare("SELECT id FROM orders WHERE bill_id IN (SELECT value FROM json_each(?))").all(list) as { id: number }[];
    const ordersOf = new Map<number, Order[]>();
    for (const o of this.deps.orders.getMany(orderIds.map((x) => x.id))) {
      const own = ordersOf.get(o.billId!);
      if (own) own.push(o);
      else ordersOf.set(o.billId!, [o]);
    }
    const rows = this.db.prepare("SELECT * FROM table_bills WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").all(list) as Row[];
    return rows.map((r) => {
      const orders = ordersOf.get(r.id) ?? [];
      const { subtotalCents, serviceFeeCents, totalCents } = billTotals(r, orders);
      return {
        id: r.id as number,
        openedBy: r.opened_by as number | null,
        closedAt: r.closed_at as string,
        orders,
        totals: { subtotalCents, serviceFeeCents, discountCents: r.discount_cents as number, totalCents },
      };
    });
  }

  /** Conta aberta da mesa (a "comanda" atual). */
  getOpenByTable(tableId: number): Bill {
    const table = this.deps.tables.get(tableId);
    if (!table.openBillId) throw new AppError(`Mesa ${table.number} não tem conta aberta`, 404);
    return this.get(table.openBillId);
  }

  /** Abre a conta antes do primeiro pedido (clientes sentaram). */
  /** `viewer` = quem pede: garçom/caixa só ligam a conta a cliente ativo (inativo dá 404). */
  open(
    tableId: number,
    input: z.input<typeof openBillSchema> = {},
    userId: number | null = null,
    viewer?: AuthUser,
  ): Bill {
    const data = openBillSchema.parse(input);
    return transaction(this.db, () => {
      const customer = data.customerId ? this.deps.customers.get(data.customerId, viewer) : null;
      const id = this.deps.tables.openBill(
        tableId,
        { ...data, customerName: data.customerName ?? customer?.name },
        userId,
      );
      return this.get(id);
    });
  }

  update(id: number, input: z.input<typeof updateBillSchema>, viewer?: AuthUser): Bill {
    const d = updateBillSchema.parse(input);
    return transaction(this.db, () => {
      const bill = this.assertOpen(id);
      const customer = d.customerId ? this.deps.customers.get(d.customerId, viewer) : null;
      this.db
        .prepare(
          `UPDATE table_bills SET customer_id = ?, customer_name = ?, service_fee_percent = ?, discount_cents = ?, notes = ?
           WHERE id = ?`,
        )
        .run(
          d.customerId === undefined ? bill.customerId : d.customerId,
          d.customerName !== undefined ? d.customerName : (customer?.name ?? bill.customerName),
          d.serviceFeePercent ?? bill.serviceFeePercent,
          d.discountCents ?? bill.totals.discountCents,
          d.notes === undefined ? bill.notes : d.notes,
          id,
        );
      // Desconto maior que subtotal + taxa daria total negativo (a transação desfaz a gravação).
      if (this.get(id).totals.totalCents < 0) throw new AppError("Desconto maior que o valor da conta");
      this.recordDiscount(id, bill.totals.discountCents, d.discountCents, viewer?.id ?? null);
      return this.assertNotOverpaid(id);
    });
  }

  // -------------------------------------------------------------------------
  // Comandas individuais e pagamentos
  // -------------------------------------------------------------------------

  /** Cria uma comanda individual na conta (ex.: uma por pessoa da mesa). */
  addTab(id: number, input: z.input<typeof addTabSchema>, viewer?: AuthUser): Bill {
    const d = addTabSchema.parse(input);
    this.assertOpen(id);
    if (d.customerId) this.deps.customers.get(d.customerId, viewer);
    this.db
      .prepare("INSERT INTO bill_tabs (bill_id, label, customer_id, created_at) VALUES (?, ?, ?, ?)")
      .run(id, d.label, d.customerId ?? null, nowIso());
    return this.get(id);
  }

  /**
   * Pagamento parcial: abate da conta (ou de uma comanda) sem fechá-la.
   * Ex.: uma pessoa paga a sua comanda e vai embora; a mesa continua aberta.
   */
  pay(id: number, input: z.input<typeof payBillSchema>): { bill: Bill; receivables: Receivable[] } {
    const d = payBillSchema.parse(input);
    return transaction(this.db, () => {
      const bill = this.assertOpen(id);
      const amount = d.payments.reduce((s, p) => s + p.amountCents, 0);
      let limit = bill.totals.remainingCents;
      let customerId = bill.customerId;
      let customerName = bill.customerName;
      if (d.tabId) {
        const part = bill.parts.find((p) => p.tabId === d.tabId);
        if (!part) throw new AppError(`A comanda ${d.tabId} não é desta conta`);
        limit = Math.min(limit, part.remainingCents);
        if (part.customerId) {
          customerId = part.customerId;
          customerName = this.deps.customers.get(part.customerId).name;
        } else {
          customerName = customerName ?? part.label;
        }
      }
      if (amount > limit) {
        throw new AppError(`Pagamento de ${amount} centavos é maior que o que falta (${limit})`);
      }
      this.deps.receivables.assertPayments(d.payments, amount, customerName); // valida fiado/"outros"
      const receivables = this.registerPayments(bill, d.payments, d.tabId ?? null, customerId, customerName);
      return { bill: this.get(id), receivables };
    });
  }

  /** Divide o que falta pagar igualmente entre N pessoas (centavos que sobram vão para as primeiras). */
  split(id: number, people: number): { remainingCents: number; people: number; sharesCents: number[] } {
    if (!Number.isInteger(people) || people < 1 || people > 50) throw new AppError("Informe de 1 a 50 pessoas");
    const remaining = this.get(id).totals.remainingCents;
    const base = Math.floor(remaining / people);
    const extra = remaining - base * people;
    return {
      remainingCents: remaining,
      people,
      sharesCents: Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0)),
    };
  }

  /**
   * Fecha a conta e libera a(s) mesa(s).
   * - Todos os pedidos precisam estar entregues (ou cancelados).
   * - `payments` paga o que falta (precisa ser exatamente o que falta).
   * - Os pedidos viram "fechado" e é gerada uma conta a receber por pagamento.
   * - Se não há nada a pagar (todos os pedidos cancelados), a conta é cancelada
   *   e a mesa liberada sem pagamento.
   */
  close(
    id: number,
    input: z.input<typeof closeBillSchema>,
    actorId: number | null = null,
  ): { bill: Bill; receivables: Receivable[]; loyaltyReward: LoyaltyReward | null } {
    const d = closeBillSchema.parse(input);
    return transaction(this.db, () => {
      let bill = this.assertOpen(id);
      if (bill.pendingOrderIds.length) {
        throw new ConflictError(
          `A conta ainda tem pedidos não entregues: ` +
            bill.pendingOrderIds.map((o) => `#${o}`).join(", ") +
            ". Entregue ou cancele antes de fechar a conta",
        );
      }
      if (d.discountCents !== undefined) {
        this.db.prepare("UPDATE table_bills SET discount_cents = ? WHERE id = ?").run(d.discountCents, id);
        this.recordDiscount(id, bill.totals.discountCents, d.discountCents, actorId);
        bill = this.assertNotOverpaid(id);
      }
      if (bill.totals.totalCents < 0) throw new AppError("Desconto maior que o valor da conta");

      const nothingToPay = bill.totals.subtotalCents === 0 && bill.totals.paidCents === 0;
      let receivables: Receivable[] = [];
      if (nothingToPay) {
        if (d.payments.length) throw new AppError("A conta não tem nada a pagar; feche sem pagamentos");
      } else if (bill.totals.remainingCents > 0) {
        if (!d.payments.length) {
          throw new AppError(`Ainda faltam ${bill.totals.remainingCents} centavos para fechar a conta`);
        }
        this.deps.receivables.assertPayments(d.payments, bill.totals.remainingCents, bill.customerName);
        receivables = this.registerPayments(bill, d.payments, null, bill.customerId, bill.customerName);
      } else if (d.payments.length) {
        throw new AppError("A conta já está paga; feche sem pagamentos");
      }

      const now = nowIso();
      for (const o of bill.orders) {
        if (o.status === "entregue") this.deps.orders.markClosed(o.id, now);
        // Pedido aberto sem nenhum item (lançado por engano): é cancelado junto.
        else if (o.status === "aberto" && o.items.length === 0) this.deps.orders.markCanceled(o.id, "Pedido vazio", now);
      }
      this.db
        .prepare("UPDATE table_bills SET status = ?, closed_at = ? WHERE id = ?")
        .run(nothingToPay ? "cancelada" : "paga", now, id);
      for (const t of bill.tables) this.deps.tables.writeStatus(t.id, "livre");
      // Fidelidade: a conta paga de um cliente cadastrado ganha um carimbo
      const loyaltyReward = nothingToPay
        ? null
        : this.deps.loyalty.registerSale({ customerId: bill.customerId, billId: id, totalCents: bill.totals.totalCents });
      return { bill: this.get(id), receivables, loyaltyReward };
    });
  }

  // -------------------------------------------------------------------------
  // Juntar, separar e transferir mesas
  // -------------------------------------------------------------------------

  /**
   * Junta uma mesa à conta. Se a mesa estiver livre, ela passa a fazer parte da
   * conta. Se tiver uma conta aberta, aquela conta é unida a esta: pedidos,
   * comandas, pagamentos já feitos e mesas passam para cá.
   */
  joinTable(id: number, input: z.input<typeof joinTableSchema>): Bill {
    const { tableId } = joinTableSchema.parse(input);
    return transaction(this.db, () => {
      const bill = this.assertOpen(id);
      const table = this.deps.tables.get(tableId);
      if (bill.tables.some((t) => t.id === tableId)) throw new AppError(`A mesa ${table.number} já faz parte desta conta`);
      if (table.status === "inativa") throw new AppError(`Mesa ${table.number} está inativa`);
      if (table.openBillId) {
        this.mergeBill(id, table.openBillId);
      } else {
        this.db.prepare("INSERT INTO bill_tables (bill_id, table_id) VALUES (?, ?)").run(id, tableId);
        this.deps.tables.writeStatus(tableId, "ocupada");
      }
      return this.get(id);
    });
  }

  /**
   * Separa uma mesa que tinha sido juntada, desfazendo a junção: o que era dela volta para ela.
   * - Se ela tinha conta própria antes de juntar (conta "unida" a esta), essa conta reabre com
   *   as mesas, comandas, pagamentos e desconto que trouxe. Pagamento feito depois de juntar
   *   numa comanda que volta vai junto (quem já pagou não paga de novo); pedido de uma comanda
   *   que volta também vai junto, de qualquer mesa.
   * - Senão, se houver pedido lançado nela, abre uma conta nova; sem pedido, ela fica livre.
   * O resto pago nesta conta depois de juntar fica aqui; nenhuma das duas pode ficar com pago
   * maior que o total (aí nada muda). Desconto que muda de conta entra na trilha.
   */
  detachTable(id: number, tableId: number, actorId: number | null = null): Bill {
    return transaction(this.db, () => {
      const bill = this.assertOpen(id);
      if (bill.tableId === tableId) {
        throw new AppError("Esta é a mesa principal da conta; transfira a conta para outra mesa em vez de separar");
      }
      const removed = this.db.prepare("DELETE FROM bill_tables WHERE bill_id = ? AND table_id = ?").run(id, tableId);
      if (!removed.changes) throw new AppError(`A mesa ${tableId} não está juntada a esta conta`);

      const prev = this.mergedBillOf(id, tableId);
      const tableIds = [tableId];
      let targetId: number | null = null;
      if (prev) {
        targetId = prev.id;
        // Comanda que volta já paga com outra taxa de serviço mudaria o valor do que foi pago.
        // Pagamento de comanda que volta, feito com taxa de serviço diferente da conta dela
        // (o pago foi calculado com a taxa da conta onde foi feito).
        const paidTabBack = this.db
          .prepare(
            `SELECT 1 FROM receivables r
               JOIN bill_tabs t ON t.id = r.tab_id
               JOIN table_bills pb ON pb.id = COALESCE(r.origin_bill_id, r.bill_id)
              WHERE r.bill_id = ? AND r.status <> 'cancelada' AND t.bill_id = ? AND t.origin_bill_id = ?
                AND pb.service_fee_percent <> (SELECT service_fee_percent FROM table_bills WHERE id = ?)
              LIMIT 1`,
          )
          .get(id, id, targetId, targetId);
        if (paidTabBack) {
          throw new ConflictError(
            "Não dá para separar: uma comanda desta mesa já foi paga com outra taxa de serviço. " +
              "Iguale a taxa de serviço das contas antes de separar.",
          );
        }
        const discountBefore = { into: this.discountOf(id), prev: prev.discountCents };
        // Desconto próprio dela = o dela menos o das contas que tinham sido unidas a ela (essas
        // continuam aqui e passam a ser "unidas" a esta conta).
        const children = this.db
          .prepare("SELECT COALESCE(SUM(discount_cents), 0) AS d FROM table_bills WHERE status = 'unida' AND merged_into_bill_id = ?")
          .get(targetId) as { d: number };
        const own = Math.max(0, prev.discountCents - children.d);
        const back = Math.min(own, discountBefore.into);
        this.db.prepare("UPDATE table_bills SET merged_into_bill_id = ? WHERE status = 'unida' AND merged_into_bill_id = ?").run(id, targetId);
        this.db
          .prepare("UPDATE table_bills SET status = 'aberta', merged_into_bill_id = NULL, closed_at = NULL, discount_cents = ? WHERE id = ?")
          .run(back, targetId);
        this.db.prepare("UPDATE table_bills SET discount_cents = discount_cents - ? WHERE id = ?").run(back, id);
        // Contas do meio da cadeia (ela unida a X, X unida a esta) deixam de contar o desconto dela.
        for (const x of prev.chain) {
          const before = this.discountOf(x);
          this.db.prepare("UPDATE table_bills SET discount_cents = MAX(0, discount_cents - ?) WHERE id = ?").run(prev.discountCents, x);
          this.recordDiscount(x, before, this.discountOf(x), actorId);
        }
        // Mesas que vieram com ela voltam.
        const extra = this.db.prepare("SELECT table_id FROM bill_tables WHERE bill_id = ? AND origin_bill_id = ?").all(id, targetId) as {
          table_id: number;
        }[];
        for (const t of extra) {
          this.db.prepare("DELETE FROM bill_tables WHERE bill_id = ? AND table_id = ?").run(id, t.table_id);
          this.db.prepare("INSERT OR IGNORE INTO bill_tables (bill_id, table_id) VALUES (?, ?)").run(targetId, t.table_id);
          tableIds.push(t.table_id);
        }
        // Comandas dela voltam. Pagamento de comanda segue a comanda; pagamento sem comanda
        // segue a conta de onde veio.
        this.db.prepare("UPDATE bill_tabs SET bill_id = ?, origin_bill_id = NULL WHERE bill_id = ? AND origin_bill_id = ?").run(targetId, id, targetId);
        this.db
          .prepare(
            `UPDATE receivables SET bill_id = ?, origin_bill_id = NULL
              WHERE bill_id = ? AND ((tab_id IS NULL AND origin_bill_id = ?) OR tab_id IN (SELECT id FROM bill_tabs WHERE bill_id = ?))`,
          )
          .run(targetId, id, targetId, targetId);
        this.recordDiscount(id, discountBefore.into, discountBefore.into - back, actorId);
        this.recordDiscount(targetId, discountBefore.prev, back, actorId);
      }

      const marks = tableIds.map(() => "?").join(",");
      // Pedidos das mesas que voltam ou das comandas que voltam. Pedido de comanda que fica aqui
      // e já tem pagamento fica onde foi pago (senão seria cobrado de novo na outra conta).
      const orders = this.db
        .prepare(
          `SELECT id, status FROM orders o WHERE o.bill_id = ?
             AND (o.table_id IN (${marks}) OR o.tab_id IN (SELECT id FROM bill_tabs WHERE bill_id = ?))
             AND NOT (o.tab_id IS NOT NULL
                      AND o.tab_id NOT IN (SELECT id FROM bill_tabs WHERE bill_id = ?)
                      AND EXISTS (SELECT 1 FROM receivables r WHERE r.tab_id = o.tab_id AND r.status <> 'cancelada'))`,
        )
        .all(id, ...tableIds, targetId ?? -1, targetId ?? -1) as { id: number; status: string }[];
      if (targetId === null && orders.some((o) => o.status !== "cancelado")) {
        targetId = this.deps.tables.openBill(tableId, {}, actorId ?? bill.openedBy ?? null);
      }
      if (targetId !== null) {
        const move = this.db.prepare(
          `UPDATE orders SET bill_id = ?, updated_at = ?,
                  tab_id = CASE WHEN tab_id IN (SELECT id FROM bill_tabs WHERE bill_id = ?) THEN tab_id ELSE NULL END
            WHERE id = ?`,
        );
        for (const o of orders) move.run(targetId, nowIso(), targetId, o.id);
      }
      // Nenhum pedido desta conta fica apontando para comanda que foi embora.
      this.db
        .prepare("UPDATE orders SET tab_id = NULL WHERE bill_id = ? AND tab_id IS NOT NULL AND tab_id NOT IN (SELECT id FROM bill_tabs WHERE bill_id = ?)")
        .run(id, id);
      this.deps.tables.writeStatus(tableId, targetId !== null ? "ocupada" : "livre");
      for (const check of targetId !== null ? [id, targetId] : [id]) {
        const t = this.get(check).totals;
        if (t.totalCents < t.paidCents) {
          throw new ConflictError(
            t.totalCents < 0
              ? `Não dá para separar: o desconto da conta #${check} ficaria maior que o que sobra nela. Ajuste o desconto antes de separar.`
              : `Não dá para separar: a conta #${check} ficaria com R$ ${(t.paidCents / 100).toFixed(2).replace(".", ",")} pagos ` +
                  `e total de R$ ${(t.totalCents / 100).toFixed(2).replace(".", ",")}. Cancele o pagamento no financeiro ou feche a conta juntada antes de separar.`,
          );
        }
      }
      return this.get(id);
    });
  }

  /**
   * A conta que a mesa tinha antes de ser juntada (status "unida", que deu nesta conta), com as
   * contas do meio da cadeia (ela unida a X, X unida a esta).
   */
  private mergedBillOf(intoId: number, tableId: number): { id: number; discountCents: number; chain: number[] } | null {
    const rows = this.db
      .prepare("SELECT id, merged_into_bill_id, discount_cents FROM table_bills WHERE status = 'unida' AND table_id = ? ORDER BY id DESC")
      .all(tableId) as { id: number; merged_into_bill_id: number | null; discount_cents: number }[];
    for (const r of rows) {
      const chain: number[] = [];
      let at = r.merged_into_bill_id;
      for (let hops = 0; at !== null && at !== intoId && hops < 20; hops++) {
        const next = this.db.prepare("SELECT merged_into_bill_id FROM table_bills WHERE id = ? AND status = 'unida'").get(at) as
          | { merged_into_bill_id: number | null }
          | undefined;
        chain.push(at);
        at = next?.merged_into_bill_id ?? null;
      }
      if (at === intoId) return { id: r.id, discountCents: r.discount_cents, chain };
      // Ou ainda tem mesa, comanda ou pagamento dela nesta conta (cadeia desfeita pela metade).
      const hasItems = this.db
        .prepare(
          `SELECT 1 FROM receivables WHERE bill_id = ? AND origin_bill_id = ?
           UNION ALL SELECT 1 FROM bill_tabs WHERE bill_id = ? AND origin_bill_id = ?
           UNION ALL SELECT 1 FROM bill_tables WHERE bill_id = ? AND origin_bill_id = ? LIMIT 1`,
        )
        .get(intoId, r.id, intoId, r.id, intoId, r.id);
      if (hasItems) return { id: r.id, discountCents: r.discount_cents, chain: [] };
    }
    return null;
  }

  private discountOf(id: number): number {
    return (this.db.prepare("SELECT discount_cents FROM table_bills WHERE id = ?").get(id) as { discount_cents: number }).discount_cents;
  }

  /** Transfere a conta para outra mesa livre (ex.: clientes trocaram de mesa). */
  transfer(id: number, input: z.input<typeof transferSchema>): Bill {
    const { toTableId } = transferSchema.parse(input);
    return transaction(this.db, () => {
      const bill = this.assertOpen(id);
      const target = this.deps.tables.get(toTableId);
      if (target.status === "inativa") throw new AppError(`Mesa ${target.number} está inativa`);
      if (target.openBillId) {
        throw new ConflictError(`A mesa ${target.number} tem a conta #${target.openBillId} aberta; use juntar mesas`);
      }
      const oldTableId = bill.tableId;
      this.db.prepare("UPDATE table_bills SET table_id = ? WHERE id = ?").run(toTableId, id);
      // Pedidos lançados na mesa antiga passam a ser da nova (comandas e tickets mostram a mesa atual).
      this.db.prepare("UPDATE orders SET table_id = ? WHERE bill_id = ? AND table_id = ?").run(toTableId, id, oldTableId);
      this.deps.tables.writeStatus(oldTableId, "livre");
      this.deps.tables.writeStatus(toTableId, "ocupada");
      return this.get(id);
    });
  }

  /**
   * Divide a mesa: move pedidos desta conta para a conta de outra mesa (abre uma
   * se ela estiver livre). Ex.: parte do grupo vai para outra mesa e paga separado.
   */
  moveOrders(id: number, input: z.input<typeof moveOrdersSchema>, userId: number | null = null): {
    from: Bill;
    to: Bill;
  } {
    const d = moveOrdersSchema.parse(input);
    return transaction(this.db, () => {
      const bill = this.assertOpen(id);
      if (bill.tables.some((t) => t.id === d.toTableId)) {
        throw new AppError("A mesa de destino já faz parte desta conta");
      }
      for (const orderId of d.orderIds) {
        const order = bill.orders.find((o) => o.id === orderId);
        if (!order) throw new AppError(`O pedido #${orderId} não é desta conta`);
        if (order.status === "cancelado" || order.status === "fechado") {
          throw new ConflictError(`O pedido #${orderId} está "${order.status}"`);
        }
      }
      const targetBillId = this.deps.tables.ensureOpenBill(d.toTableId, userId);
      const move = this.db.prepare("UPDATE orders SET bill_id = ?, table_id = ?, tab_id = NULL, updated_at = ? WHERE id = ?");
      for (const orderId of d.orderIds) move.run(targetBillId, d.toTableId, nowIso(), orderId);
      this.assertNotOverpaid(id);
      return { from: this.get(id), to: this.get(targetBillId) };
    });
  }

  // -------------------------------------------------------------------------
  // Pré-conta (extrato para o cliente conferir antes de pagar)
  // -------------------------------------------------------------------------
  /** `role` = quem pede (mesmo corte do `get`: garçom/caixa só contas abertas ou de hoje). */
  receipt(id: number, tabId?: number, role?: Role): string {
    const bill = this.get(id, role);
    const part = tabId ? bill.parts.find((p) => p.tabId === tabId) : null;
    if (tabId && !part) throw new AppError(`A comanda ${tabId} não é desta conta`);
    const orders = part ? bill.orders.filter((o) => part.orderIds.includes(o.id)) : bill.orders;

    // Agrupa itens iguais (mesmo produto e preço) somando as quantidades.
    const lines = new Map<string, { name: string; qty: number; total: number }>();
    for (const o of orders) {
      for (const i of o.items) {
        if (i.status === "cancelado") continue;
        const key = `${i.productId}:${i.unitPriceCents}`;
        const line = lines.get(key) ?? { name: i.productName, qty: 0, total: 0 };
        line.qty += i.quantity;
        line.total += i.totalCents;
        lines.set(key, line);
      }
    }
    const t = part
      ? {
          subtotalCents: part.subtotalCents,
          serviceFeeCents: part.serviceFeeCents,
          discountCents: 0,
          totalCents: part.totalCents,
          paidCents: part.paidCents,
          remainingCents: part.remainingCents,
        }
      : bill.totals;
    const out = [
      "=".repeat(RECEIPT_WIDTH),
      centerLine("MASSA DE FORNO"),
      centerLine("*** CONFERENCIA DE CONTA ***"),
      centerLine("(nao e documento fiscal)"),
      "=".repeat(RECEIPT_WIDTH),
      row(`Mesa ${bill.tables.map((x) => x.number).join("+")}`, `Conta #${bill.id}`),
      ...(part ? [`Comanda: ${part.label}`] : []),
      ...(bill.customerName && !part ? [`Cliente: ${bill.customerName}`] : []),
      formatLocalDateTime(nowIso()),
      "-".repeat(RECEIPT_WIDTH),
      ...[...lines.values()].map((l) => row(`${l.qty}x ${l.name}`.slice(0, RECEIPT_WIDTH - 13), money(l.total))),
      "-".repeat(RECEIPT_WIDTH),
      row("Subtotal", money(t.subtotalCents)),
      row(`Servico (${bill.serviceFeePercent}%)`, money(t.serviceFeeCents)),
      ...(t.discountCents ? [row("Desconto", `- ${money(t.discountCents)}`)] : []),
      row("TOTAL", money(t.totalCents)),
      ...(t.paidCents ? [row("Ja pago", `- ${money(t.paidCents)}`), row("FALTA PAGAR", money(t.remainingCents))] : []),
      "=".repeat(RECEIPT_WIDTH),
    ];
    return out.join("\n") + "\n";
  }

  // -------------------------------------------------------------------------
  // Auxiliares
  // -------------------------------------------------------------------------
  private registerPayments(
    bill: Bill,
    payments: PaymentInput[],
    tabId: number | null,
    customerId: number | null,
    customerName: string | null,
  ): Receivable[] {
    const tables = bill.tables.map((t) => t.number).join("+");
    return payments.map((p) =>
      this.deps.receivables.createFromSale({
        description: `Mesa ${tables} - conta #${bill.id}${tabId ? ` - comanda ${tabId}` : ""}`,
        billId: bill.id,
        tabId,
        customerId,
        paymentMethod: p.method,
        amountCents: p.amountCents,
        customerName,
        dueDate: p.dueDate,
      }),
    );
  }

  /** Une a conta `fromId` à conta `intoId`. */
  private mergeBill(intoId: number, fromId: number): void {
    const from = this.assertOpen(fromId);
    this.db.prepare("UPDATE orders SET bill_id = ? WHERE bill_id = ?").run(intoId, fromId);
    // origin_bill_id guarda de onde vieram, para voltarem se a mesa for separada.
    this.db
      .prepare("UPDATE bill_tabs SET origin_bill_id = COALESCE(origin_bill_id, ?), bill_id = ? WHERE bill_id = ?")
      .run(fromId, intoId, fromId);
    this.db
      .prepare("UPDATE receivables SET origin_bill_id = COALESCE(origin_bill_id, ?), bill_id = ? WHERE bill_id = ?")
      .run(fromId, intoId, fromId);
    // Mesas dela vêm junto, lembrando de onde vieram (voltam ao separar).
    this.db
      .prepare(
        `INSERT OR IGNORE INTO bill_tables (bill_id, table_id, origin_bill_id)
         SELECT ?, table_id, COALESCE(origin_bill_id, ?) FROM bill_tables WHERE bill_id = ?`,
      )
      .run(intoId, fromId, fromId);
    this.db.prepare("INSERT OR IGNORE INTO bill_tables (bill_id, table_id, origin_bill_id) VALUES (?, ?, ?)").run(intoId, from.tableId, fromId);
    this.db.prepare("DELETE FROM bill_tables WHERE bill_id = ?").run(fromId);
    // Desconto já dado na conta de origem continua valendo.
    if (from.totals.discountCents) {
      this.db
        .prepare("UPDATE table_bills SET discount_cents = discount_cents + ? WHERE id = ?")
        .run(from.totals.discountCents, intoId);
    }
    this.db
      .prepare("UPDATE table_bills SET status = 'unida', merged_into_bill_id = ?, closed_at = ? WHERE id = ?")
      .run(intoId, nowIso(), fromId);
  }

  /** Depois de mudar desconto/pedidos: o total não pode ficar menor que o já pago. */
  private assertNotOverpaid(id: number): Bill {
    const bill = this.get(id);
    if (bill.totals.totalCents < bill.totals.paidCents) {
      throw new ConflictError(
        `O total da conta (${bill.totals.totalCents}) ficaria menor que o já pago (${bill.totals.paidCents})`,
      );
    }
    return bill;
  }

  private assertOpen(id: number): Bill {
    const bill = this.get(id);
    if (bill.status !== "aberta") throw new ConflictError(`Conta #${id} já está "${bill.status}"`);
    return bill;
  }

  /** `role`: os pedidos são montados com o perfil de quem pede (corte e `viewFor`). */
  private toBill(r: Row, role?: Role): Bill {
    const orders = this.deps.orders
      .list({ billId: r.id }, role)
      .map((o) => (role ? this.deps.orders.viewFor(role, o) : o))
      .reverse(); // mais antigo primeiro
    const { valid, fee, subtotalCents, serviceFeeCents, totalCents } = billTotals(r, orders);

    const payments = this.db
      .prepare(
        "SELECT tab_id, SUM(amount_cents) AS v FROM receivables WHERE bill_id = ? AND status != 'cancelada' GROUP BY tab_id",
      )
      .all(r.id) as Row[];
    const paidCents = payments.reduce((s, p) => s + p.v, 0);

    // Partes: cada comanda + a parte geral (pedidos sem comanda), se existir.
    const tabs = this.db.prepare("SELECT * FROM bill_tabs WHERE bill_id = ? ORDER BY id").all(r.id) as Row[];
    const part = (tabId: number | null, label: string, customerId: number | null): BillPart => {
      const own = valid.filter((o) => o.tabId === tabId);
      const sub = own.reduce((s, o) => s + o.totals.subtotalCents, 0);
      const total = sub + fee(sub);
      const paid = payments.find((p) => p.tab_id === tabId)?.v ?? 0;
      return {
        tabId,
        label,
        customerId,
        orderIds: own.map((o) => o.id),
        subtotalCents: sub,
        serviceFeeCents: fee(sub),
        totalCents: total,
        paidCents: paid,
        remainingCents: Math.max(0, total - paid),
      };
    };
    const parts = tabs.map((t) => part(t.id, t.label, t.customer_id));
    if (tabs.length && valid.some((o) => o.tabId === null)) parts.push(part(null, "Geral (sem comanda)", null));

    const extraTables = this.db
      .prepare(
        "SELECT t.id, t.number FROM bill_tables bt JOIN tables t ON t.id = bt.table_id WHERE bt.bill_id = ? ORDER BY t.number",
      )
      .all(r.id) as Row[];
    return {
      id: r.id,
      tableId: r.table_id,
      tableNumber: r.table_number,
      tables: [
        { id: r.table_id, number: r.table_number, main: true },
        ...extraTables.map((t) => ({ id: t.id, number: t.number, main: false })),
      ],
      status: r.status,
      mergedIntoBillId: r.merged_into_bill_id,
      customerId: r.customer_id,
      customerName: r.customer_name,
      serviceFeePercent: r.service_fee_percent,
      notes: r.notes,
      openedBy: r.opened_by,
      orders,
      // Pedidos com algum item ainda não entregue (pedido vazio não conta).
      pendingOrderIds: valid
        .filter((o) => o.items.length > 0 && o.status !== "entregue" && o.status !== "fechado")
        .map((o) => o.id),
      parts,
      totals: {
        subtotalCents,
        serviceFeeCents,
        discountCents: r.discount_cents,
        totalCents,
        paidCents,
        remainingCents: Math.max(0, totalCents - paidCents),
      },
      openedAt: r.opened_at,
      closedAt: r.closed_at,
    };
  }
}

/** Valores da conta (sem os pagamentos) a partir dos pedidos dela. Regra única: tela da conta e relatórios. */
function billTotals(r: Row, orders: Order[]) {
  const valid = orders.filter((o) => o.status !== "cancelado");
  const fee = (subtotal: number) => Math.round((subtotal * r.service_fee_percent) / 100);
  const subtotalCents = valid.reduce((sum, o) => sum + o.totals.subtotalCents, 0);
  const serviceFeeCents = fee(subtotalCents);
  return { valid, fee, subtotalCents, serviceFeeCents, totalCents: subtotalCents + serviceFeeCents - r.discount_cents };
}

const SELECT = "SELECT b.*, t.number AS table_number FROM table_bills b JOIN tables t ON t.id = b.table_id";

function money(c: number): string {
  return `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;
}

function row(left: string, right: string): string {
  const space = RECEIPT_WIDTH - left.length - right.length;
  return space >= 1 ? left + " ".repeat(space) + right : `${left}\n${" ".repeat(RECEIPT_WIDTH - right.length)}${right}`;
}

function centerLine(text: string): string {
  return " ".repeat(Math.max(0, Math.floor((RECEIPT_WIDTH - text.length) / 2))) + text;
}
