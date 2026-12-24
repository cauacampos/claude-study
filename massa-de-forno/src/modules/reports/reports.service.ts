import { setImmediate as nextTurn } from "node:timers/promises";
import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError } from "../../shared/errors.js";
import { addDays, localParts, today } from "../../shared/dates.js";
import { Turns } from "../../shared/turns.js";
import { dateOnly } from "../../shared/validation.js";
import type { OrdersService, OrderItem } from "../orders/orders.service.js";
import type { BillsService } from "../bills/bills.service.js";

// ---------------------------------------------------------------------------
// Filtros
// ---------------------------------------------------------------------------
export const periodSchema = z.object({
  from: dateOnly.optional(), // padrão: hoje
  to: dateOnly.optional(), // padrão: igual a "from"
  /** Todo o período: do primeiro registro do sistema até hoje (ignora from/to e o limite de um ano). */
  all: z.literal("true").optional(),
});
/** Mantido com o nome antigo para quem já usa. */
export const summaryFiltersSchema = periodSchema;

export const dreSchema = z.object({
  /** Mês no formato AAAA-MM (padrão: mês atual). Ou use from/to. */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
});

export const cashFlowSchema = z.object({
  days: z.coerce.number().int().min(1).max(180).default(30),
  /** Saldo atual em conta/caixa, para projetar o saldo dia a dia. */
  openingBalanceCents: z.coerce.number().int().default(0),
});

type Period = { from: string; to: string };
type Row = Record<string, any>;

/**
 * Uma venda paga: uma conta de mesa ou um pedido de balcão/delivery.
 * É a base de quase todos os relatórios.
 */
interface Sale {
  kind: "mesa" | "balcao" | "delivery";
  id: number; // id da conta (mesa) ou do pedido
  closedAt: string;
  date: string; // data local
  hour: number;
  weekday: number;
  userId: number | null; // garçom que abriu a conta / quem lançou o pedido
  subtotalCents: number;
  serviceFeeCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  /** Total da venda sem a gorjeta (gorjeta é da equipe, não é faturamento). */
  totalCents: number;
  /** Gorjeta paga junto (pedido do site); fica fora do faturamento. */
  tipCents: number;
  /** Itens cobrados (primeiro nível, sem cancelados). */
  items: OrderItem[];
  /** Itens preparados (escolhas de combo no lugar do combo), para tempos de preparo. */
  leafItems: OrderItem[];
}

/** Onde achar uma venda paga: o que basta para dividir o período em lotes. */
type SaleRef = { mesa: boolean; id: number; closed_at: string };

/**
 * Vendas carregadas de cada vez. A API é um processo só: um período longo de uma vez deixaria o
 * caixa e a cozinha esperando (e encheria a memória). Entre um lote e outro ela atende as outras telas.
 */
const SALES_PER_BATCH = 250;

/**
 * Relatórios longos (mais de um mês) ao mesmo tempo. A cada volta a API faz um lote de cada
 * relatório aberto: sem limite, muitos juntos fariam as outras telas esperar. Os curtos não entram
 * na fila.
 */
const LONG_REPORTS_AT_ONCE = 2;
const LONG_PERIOD_DAYS = 31;

const WEEKDAY_NAMES = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

// ---------------------------------------------------------------------------
// Tipos de saída
// ---------------------------------------------------------------------------
export interface Summary {
  period: Period;
  sales: {
    /** Vendas pagas: contas de mesa + pedidos de balcão/delivery. */
    closedSales: number;
    canceledOrders: number;
    revenueCents: number;
    /** Taxas das formas de pagamento (maquininha, vale). */
    feesCents: number;
    netRevenueCents: number;
    /** Faturamento / vendas (na mesa, é o valor médio por conta). */
    averageTicketCents: number;
    /** Gorjetas pagas junto com os pedidos do site: fora do faturamento, a repassar à equipe. */
    tipsCents: number;
    byPaymentMethod: Record<string, number>;
    byChannel: Record<string, { sales: number; revenueCents: number }>;
  };
  finance: {
    receivablesPendingCents: number;
    receivablesOverdueCents: number;
    payablesPendingCents: number;
    payablesOverdueCents: number;
    payablesDueInPeriodCents: number;
  };
  lowStock: { id: number; name: string; unit: string; stockQuantity: number; minStock: number }[];
}

export interface ProductRanking {
  productId: number;
  productName: string;
  category: string;
  quantity: number;
  revenueCents: number;
  /** % do faturamento de produtos. */
  sharePercent: number;
  cumulativePercent: number;
  /** Curva ABC: A = até 80% do faturamento, B = até 95%, C = o resto (inclui quem não vendeu). */
  abcClass: "A" | "B" | "C";
}

// ---------------------------------------------------------------------------
// Serviço
// ---------------------------------------------------------------------------

/**
 * Relatórios somente-leitura. As datas são as do fuso do restaurante
 * (APP_TIMEZONE): uma venda fechada às 22h30 de segunda conta na segunda,
 * mesmo que em UTC já seja terça.
 *
 * Os que percorrem as vendas andam em lotes (`saleBatches`) e por isso são assíncronos. `signal`
 * interrompe o relatório no próximo lote, quando quem pediu já desistiu.
 */
export class ReportsService {
  private readonly longReports = new Turns(LONG_REPORTS_AT_ONCE);

  constructor(
    private readonly db: Database,
    private readonly deps: { orders: OrdersService; bills: BillsService },
    private readonly salesPerBatch = SALES_PER_BATCH,
  ) {}

  /** As datas que um filtro alcança (a tela mostra desde quando vai "todo o período"). */
  range(input: z.input<typeof periodSchema> = {}): Period {
    return this.period(input);
  }

  // -------------------------------------------------------------------------
  // Resumo
  // -------------------------------------------------------------------------
  async summary(input: z.input<typeof periodSchema> = {}, signal?: AbortSignal): Promise<Summary> {
    const period = this.period(input);
    const now = today();

    const byChannel: Record<string, { sales: number; revenueCents: number }> = {};
    const byPaymentMethod: Record<string, number> = {};
    let closedSales = 0;
    let revenueCents = 0;
    let tipsCents = 0;
    let feesCents = 0;
    for await (const sales of this.saleBatches(period, signal)) {
      closedSales += sales.length;
      for (const s of sales) {
        const c = (byChannel[s.kind] ??= { sales: 0, revenueCents: 0 });
        c.sales++;
        c.revenueCents += s.totalCents;
        revenueCents += s.totalCents;
        tipsCents += s.tipCents;
      }
      for (const p of this.salePayments(sales)) {
        byPaymentMethod[p.payment_method] = (byPaymentMethod[p.payment_method] ?? 0) + p.amount_cents;
        feesCents += p.fee_cents;
      }
    }
    const canceled = this.inPeriod(
      this.db
        .prepare("SELECT closed_at FROM orders WHERE status = 'cancelado' AND closed_at BETWEEN ? AND ?")
        .all(...this.utcWindow(period)) as Row[],
      "closed_at",
      period,
    ).length;

    const sum = (sql: string, ...params: string[]): number =>
      ((this.db.prepare(sql).get(...params) as Row).total as number | null) ?? 0;

    return {
      period,
      sales: {
        closedSales,
        canceledOrders: canceled,
        revenueCents,
        feesCents,
        netRevenueCents: revenueCents - feesCents,
        averageTicketCents: closedSales ? Math.round(revenueCents / closedSales) : 0,
        /** Gorjetas recebidas (fora do faturamento; a repassar à equipe). */
        tipsCents,
        byPaymentMethod,
        byChannel,
      },
      finance: {
        receivablesPendingCents: sum("SELECT SUM(amount_cents) AS total FROM receivables WHERE status = 'pendente'"),
        receivablesOverdueCents: sum(
          "SELECT SUM(amount_cents) AS total FROM receivables WHERE status = 'pendente' AND due_date < ?",
          now,
        ),
        payablesPendingCents: sum("SELECT SUM(amount_cents) AS total FROM payables WHERE status = 'pendente'"),
        payablesOverdueCents: sum(
          "SELECT SUM(amount_cents) AS total FROM payables WHERE status = 'pendente' AND due_date < ?",
          now,
        ),
        payablesDueInPeriodCents: sum(
          "SELECT SUM(amount_cents) AS total FROM payables WHERE status = 'pendente' AND due_date BETWEEN ? AND ?",
          period.from,
          period.to,
        ),
      },
      lowStock: (
        this.db
          .prepare(
            `SELECT id, name, unit, stock_quantity, min_stock FROM ingredients
             WHERE active = 1 AND stock_quantity <= min_stock ORDER BY name`,
          )
          .all() as Row[]
      ).map((r) => ({
        id: r.id,
        name: r.name,
        unit: r.unit,
        stockQuantity: r.stock_quantity,
        minStock: r.min_stock,
      })),
    };
  }

  // -------------------------------------------------------------------------
  // Produtos: mais e menos vendidos, curva ABC
  // -------------------------------------------------------------------------
  async products(
    input: z.input<typeof periodSchema> = {},
    signal?: AbortSignal,
  ): Promise<{ period: Period; revenueCents: number; products: ProductRanking[] }> {
    const period = this.period(input);
    const byProduct = new Map<number, { quantity: number; revenueCents: number }>();
    for await (const sales of this.saleBatches(period, signal)) {
      for (const i of sales.flatMap((s) => s.items)) {
        const p = byProduct.get(i.productId) ?? { quantity: 0, revenueCents: 0 };
        p.quantity += i.quantity;
        p.revenueCents += i.totalCents;
        byProduct.set(i.productId, p);
      }
    }
    // produtos ativos que não venderam nada também aparecem (no fim, classe C)
    const catalog = this.db.prepare("SELECT id, name, category, active FROM products").all() as Row[];
    const rows = catalog
      .filter((p) => p.active === 1 || byProduct.has(p.id))
      .map((p) => ({
        productId: p.id as number,
        productName: p.name as string,
        category: p.category as string,
        quantity: byProduct.get(p.id)?.quantity ?? 0,
        revenueCents: byProduct.get(p.id)?.revenueCents ?? 0,
      }))
      .sort((a, b) => b.revenueCents - a.revenueCents || b.quantity - a.quantity || a.productName.localeCompare(b.productName));
    const total = rows.reduce((s, r) => s + r.revenueCents, 0);
    let cumulative = 0;
    const products = rows.map((r): ProductRanking => {
      const share = total ? (r.revenueCents / total) * 100 : 0;
      // a classe é definida pelo acumulado ANTES do produto: o item que cruza 80% ainda é A
      const before = cumulative;
      cumulative += share;
      const abcClass = r.revenueCents === 0 ? "C" : before < 80 ? "A" : before < 95 ? "B" : "C";
      return { ...r, sharePercent: round2(share), cumulativePercent: round2(cumulative), abcClass };
    });
    return { period, revenueCents: total, products };
  }

  // -------------------------------------------------------------------------
  // CMV real
  // -------------------------------------------------------------------------
  /**
   * CMV real = custo do que a cozinha consumiu no período (baixas dos pedidos,
   * ao custo dos lotes usados) comparado ao faturamento de produtos.
   */
  async cmv(input: z.input<typeof periodSchema> = {}, signal?: AbortSignal) {
    const period = this.period(input);
    let productRevenue = 0;
    for await (const sales of this.saleBatches(period, signal)) productRevenue += sales.reduce((s, x) => s + x.subtotalCents, 0);
    const byIngredient = await this.consumption(period, signal);
    const cmvCents = byIngredient.reduce((s, i) => s + i.costCents, 0);
    return {
      period,
      productRevenueCents: productRevenue,
      cmvCents,
      /** CMV / faturamento de produtos (restaurantes costumam mirar 25–35%). */
      cmvPercent: productRevenue ? round2((cmvCents / productRevenue) * 100) : 0,
      grossMarginCents: productRevenue - cmvCents,
      byIngredient,
    };
  }

  // -------------------------------------------------------------------------
  // Vendas por hora e dia da semana
  // -------------------------------------------------------------------------
  async salesByTime(input: z.input<typeof periodSchema> = {}, signal?: AbortSignal) {
    const period = this.period(input);
    const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, sales: 0, revenueCents: 0 }));
    const byWeekday = WEEKDAY_NAMES.map((name, weekday) => ({
      weekday,
      name,
      days: 0, // quantos desses dias existem no período (para a média)
      sales: 0,
      revenueCents: 0,
      averageRevenuePerDayCents: 0,
    }));
    let firstSale: string | null = null;
    for await (const sales of this.saleBatches(period, signal)) {
      firstSale ??= sales[0]!.date;
      for (const s of sales) {
        byHour[s.hour]!.sales++;
        byHour[s.hour]!.revenueCents += s.totalCents;
        byWeekday[s.weekday]!.sales++;
        byWeekday[s.weekday]!.revenueCents += s.totalCents;
      }
    }
    // Em "todo o período", a média conta desde a primeira venda: os dias de cadastro e de estoque
    // antes de abrir não são dias de venda.
    const firstDay = input.all && firstSale ? firstSale : period.from;
    for (let d = firstDay; d <= period.to; d = addDays(d, 1)) {
      byWeekday[new Date(`${d}T12:00:00Z`).getUTCDay()]!.days++;
    }
    for (const w of byWeekday) w.averageRevenuePerDayCents = w.days ? Math.round(w.revenueCents / w.days) : 0;
    return { period, byHour, byWeekday };
  }

  // -------------------------------------------------------------------------
  // Garçons
  // -------------------------------------------------------------------------
  /**
   * Por quem atendeu: na mesa, quem abriu a conta; no balcão/delivery, quem
   * lançou o pedido. Traz ticket médio e os 10% de serviço gerados.
   */
  async waiters(input: z.input<typeof periodSchema> = {}, signal?: AbortSignal) {
    const period = this.period(input);
    const names = new Map(
      (this.db.prepare("SELECT id, name, role FROM users").all() as Row[]).map((u) => [u.id as number, u]),
    );
    const byUser = new Map<number | null, { sales: number; revenueCents: number; serviceFeeCents: number; items: number }>();
    for await (const sales of this.saleBatches(period, signal)) {
      for (const s of sales) {
        const e = byUser.get(s.userId) ?? { sales: 0, revenueCents: 0, serviceFeeCents: 0, items: 0 };
        e.sales++;
        e.revenueCents += s.totalCents;
        e.serviceFeeCents += s.serviceFeeCents;
        e.items += s.items.reduce((n, i) => n + i.quantity, 0);
        byUser.set(s.userId, e);
      }
    }
    return {
      period,
      waiters: [...byUser.entries()]
        .map(([userId, e]) => ({
          userId,
          name: userId === null ? "(sem usuário)" : (names.get(userId)?.name ?? `#${userId}`),
          role: userId === null ? null : (names.get(userId)?.role ?? null),
          sales: e.sales,
          revenueCents: e.revenueCents,
          averageTicketCents: Math.round(e.revenueCents / e.sales),
          serviceFeeCents: e.serviceFeeCents,
          itemsSold: e.items,
        }))
        .sort((a, b) => b.revenueCents - a.revenueCents),
    };
  }

  // -------------------------------------------------------------------------
  // Tempos de preparo
  // -------------------------------------------------------------------------
  /** Médias de fila, preparo e espera por produto e por setor (itens vendidos no período). */
  async prepTimes(input: z.input<typeof periodSchema> = {}, signal?: AbortSignal) {
    const period = this.period(input);
    type Acc = { count: number; queue: Minutes; prep: Minutes; total: Minutes };
    const empty = (): Acc => ({ count: 0, queue: new Minutes(), prep: new Minutes(), total: new Minutes() });
    const byProduct = new Map<number, Acc & { name: string; sector: string }>();
    const sectors = new Map<string, Acc>();
    for await (const sales of this.saleBatches(period, signal)) {
      for (const i of sales.flatMap((s) => s.leafItems)) {
        if (i.status === "cancelado") continue;
        let product = byProduct.get(i.productId);
        if (!product) byProduct.set(i.productId, (product = { name: i.productName, sector: i.sector, ...empty() }));
        let sector = sectors.get(product.sector);
        if (!sector) sectors.set(product.sector, (sector = empty()));
        for (const a of [product, sector]) {
          a.count += i.quantity;
          a.queue.add(i.times.queueMinutes);
          a.prep.add(i.times.prepMinutes);
          a.total.add(i.times.totalMinutes);
        }
      }
    }
    const view = (a: Acc) => ({
      items: a.count,
      avgQueueMinutes: a.queue.avg(),
      avgPrepMinutes: a.prep.avg(),
      avgTotalMinutes: a.total.avg(),
      maxTotalMinutes: a.total.max,
    });
    return {
      period,
      bySector: [...sectors.entries()].map(([sector, a]) => ({ sector, ...view(a) })),
      byProduct: [...byProduct.entries()]
        .map(([productId, a]) => ({ productId, productName: a.name, sector: a.sector, ...view(a) }))
        .sort((a, b) => (b.avgTotalMinutes ?? 0) - (a.avgTotalMinutes ?? 0)),
    };
  }

  // -------------------------------------------------------------------------
  // Perdas
  // -------------------------------------------------------------------------
  /** Saídas manuais (quebra, vencimento, descarte de lote) e ajustes para menos no inventário. */
  losses(input: z.input<typeof periodSchema> = {}) {
    const period = this.period(input);
    const rows = this.movements(period, "m.type IN ('saida', 'ajuste') AND (m.type = 'saida' OR m.quantity < 0)");
    const byIngredient = new Map<number, { ingredientId: number; name: string; unit: string; quantity: number; costCents: number }>();
    const byReason = new Map<string, number>();
    let saida = 0;
    let ajuste = 0;
    let expiredBatches = 0;
    for (const m of rows) {
      const cost = -m.cost_cents;
      if (m.type === "saida") saida += cost;
      else ajuste += cost;
      if (m.batch_id !== null && m.type === "saida") expiredBatches += cost;
      const e = byIngredient.get(m.ingredient_id) ?? {
        ingredientId: m.ingredient_id,
        name: m.name,
        unit: m.unit,
        quantity: 0,
        costCents: 0,
      };
      e.quantity = round3(e.quantity - m.quantity);
      e.costCents += cost;
      byIngredient.set(m.ingredient_id, e);
      const reason = m.type === "ajuste" ? "Diferença de inventário" : (m.reason ?? "Sem motivo");
      byReason.set(reason, (byReason.get(reason) ?? 0) + cost);
    }
    return {
      period,
      totalCents: saida + ajuste,
      /** Perdas registradas (quebra, vencimento...). */
      registeredCents: saida,
      /** Descarte de lotes (vencidos). Já incluído em registeredCents. */
      discardedBatchesCents: expiredBatches,
      /** Sumiu sem registro: diferença encontrada no inventário. */
      inventoryDifferenceCents: ajuste,
      byIngredient: [...byIngredient.values()].sort((a, b) => b.costCents - a.costCents),
      byReason: [...byReason.entries()].map(([reason, costCents]) => ({ reason, costCents })).sort((a, b) => b.costCents - a.costCents),
    };
  }

  // -------------------------------------------------------------------------
  // DRE simplificado
  // -------------------------------------------------------------------------
  /**
   * Demonstração de resultado simplificada (regime de competência):
   * vendas pelo dia do fechamento, custos pelo consumo e despesas pelo
   * vencimento. Compras de fornecedor não entram como despesa: viram estoque
   * e aparecem no CMV quando são consumidas.
   */
  async dre(input: z.input<typeof dreSchema> = {}, signal?: AbortSignal) {
    const d = dreSchema.parse(input);
    let period: Period;
    if (d.from || d.to) period = this.period({ from: d.from, to: d.to });
    else {
      const month = d.month ?? today().slice(0, 7);
      const [y, m] = month.split("-").map(Number) as [number, number];
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      period = { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
    }
    const summary = await this.summary(period, signal);
    const cmv = await this.cmv(period, signal);
    const losses = this.losses(period);
    const expenses = this.db
      .prepare(
        // Conta paga conta pelo que saiu de fato (com juros/multa ou desconto).
        `SELECT category, SUM(CASE WHEN status = 'paga' THEN COALESCE(paid_amount_cents, amount_cents) ELSE amount_cents END) AS total
         FROM payables
         WHERE status != 'cancelada' AND category != 'fornecedor' AND due_date BETWEEN ? AND ?
         GROUP BY category ORDER BY total DESC`,
      )
      .all(period.from, period.to) as Row[];
    const expensesCents = expenses.reduce((s, e) => s + e.total, 0);

    const gross = summary.sales.revenueCents;
    const fees = summary.sales.feesCents;
    const net = gross - fees;
    const grossProfit = net - cmv.cmvCents - losses.totalCents;
    const result = grossProfit - expensesCents;
    return {
      period,
      grossRevenueCents: gross,
      paymentFeesCents: fees,
      netRevenueCents: net,
      cmvCents: cmv.cmvCents,
      lossesCents: losses.totalCents,
      grossProfitCents: grossProfit,
      expenses: expenses.map((e) => ({ category: e.category as string, amountCents: e.total as number })),
      expensesCents,
      resultCents: result,
      /** Resultado / faturamento. */
      marginPercent: gross ? round2((result / gross) * 100) : 0,
    };
  }

  // -------------------------------------------------------------------------
  // Fluxo de caixa projetado
  // -------------------------------------------------------------------------
  /**
   * Entradas (contas a receber pendentes, pelo valor líquido) e saídas (contas
   * a pagar pendentes) dia a dia nos próximos N dias, com o saldo projetado.
   * O que está atrasado entra no primeiro dia.
   */
  cashFlow(input: z.input<typeof cashFlowSchema> = {}) {
    const d = cashFlowSchema.parse(input);
    const start = today();
    const end = addDays(start, d.days - 1);
    const receivables = this.db
      .prepare("SELECT due_date, net_cents FROM receivables WHERE status = 'pendente' AND due_date <= ?")
      .all(end) as Row[];
    const payables = this.db
      .prepare("SELECT due_date, amount_cents FROM payables WHERE status = 'pendente' AND due_date <= ?")
      .all(end) as Row[];
    const days = new Map<string, { inflowCents: number; outflowCents: number }>();
    for (let day = start; day <= end; day = addDays(day, 1)) days.set(day, { inflowCents: 0, outflowCents: 0 });
    let overdueIn = 0;
    let overdueOut = 0;
    for (const r of receivables) {
      if (r.due_date < start) overdueIn += r.net_cents;
      days.get(r.due_date < start ? start : r.due_date)!.inflowCents += r.net_cents;
    }
    for (const p of payables) {
      if (p.due_date < start) overdueOut += p.amount_cents;
      days.get(p.due_date < start ? start : p.due_date)!.outflowCents += p.amount_cents;
    }
    let balance = d.openingBalanceCents;
    let lowest = { date: start, balanceCents: balance };
    const list = [...days.entries()].map(([date, v]) => {
      balance += v.inflowCents - v.outflowCents;
      if (balance < lowest.balanceCents) lowest = { date, balanceCents: balance };
      return { date, ...v, balanceCents: balance };
    });
    return {
      from: start,
      to: end,
      openingBalanceCents: d.openingBalanceCents,
      overdueReceivablesCents: overdueIn,
      overduePayablesCents: overdueOut,
      totalInflowCents: list.reduce((s, x) => s + x.inflowCents, 0),
      totalOutflowCents: list.reduce((s, x) => s + x.outflowCents, 0),
      closingBalanceCents: balance,
      /** Dia de menor saldo: onde o caixa aperta. */
      lowestBalance: lowest,
      days: list,
    };
  }

  // -------------------------------------------------------------------------
  // Auxiliares
  // -------------------------------------------------------------------------
  private period(input: z.input<typeof periodSchema>): Period {
    const f = periodSchema.parse(input);
    if (f.all) return { from: this.firstDay(), to: today() };
    const from = f.from ?? today();
    const to = f.to ?? from;
    if (to < from) throw new AppError('"to" não pode ser anterior a "from"');
    if (addDays(from, 366) < to) throw new AppError("Período máximo de um ano");
    return { from, to };
  }

  /**
   * Primeiro dia com algum registro que os relatórios usam (pedido, conta de mesa ou estoque). Cada
   * mínimo sai direto de um índice; nas movimentações, um por tipo (o índice é por tipo e data).
   */
  private firstDay(): string {
    const movement = ["entrada", "saida", "ajuste", "consumo"]
      .map((type) => `UNION ALL SELECT MIN(created_at) FROM ingredient_movements WHERE type = '${type}'`)
      .join(" ");
    const { first } = this.db
      .prepare(
        `SELECT MIN(at) AS first FROM (
           SELECT MIN(created_at) AS at FROM orders UNION ALL SELECT MIN(opened_at) FROM table_bills ${movement})`,
      )
      .get() as { first: string | null };
    return first ? localParts(first).date : today();
  }

  /** Filtra linhas pela data local de um campo ISO. A consulta SQL já veio com folga de um dia. */
  private inPeriod<T extends Row>(rows: T[], field: string, period: Period): T[] {
    const [insideFrom, insideTo] = this.insideWindow(period);
    return rows.filter((r) => {
      if (r[field] > insideFrom && r[field] < insideTo) return true;
      const date = localParts(r[field]).date;
      return date >= period.from && date <= period.to;
    });
  }

  /** Janela em UTC com folga de um dia para cada lado (o filtro fino é pela data local). */
  private utcWindow(period: Period): [string, string] {
    return [addDays(period.from, -1), addDays(period.to, 1) + "T99"];
  }

  /**
   * Miolo do período em UTC (sem as pontas): dali para dentro a data local está sempre no período,
   * porque o dia local nunca passa de um dia do dia UTC. Só nas pontas é preciso converter a data.
   */
  private insideWindow(period: Period): [string, string] {
    return [addDays(period.from, 1) + "T99", addDays(period.to, -1)];
  }

  /** Espera a vez (só os longos) e devolve como liberar a vaga. Quem desistiu na fila nem começa. */
  private async start(period: Period, signal?: AbortSignal): Promise<() => void> {
    const long = addDays(period.from, LONG_PERIOD_DAYS) < period.to;
    const leave = long ? await this.longReports.enter() : () => {};
    await nextTurn();
    if (signal?.aborted) leave();
    signal?.throwIfAborted();
    return leave;
  }

  /**
   * Vendas pagas no período, da mais antiga para a mais nova, um lote de cada vez. Entre os lotes
   * a API atende as outras telas. As vendas são procuradas semana a semana: nem a lista do período
   * inteiro fica na memória. Os lotes nunca vêm vazios.
   */
  private async *saleBatches(period: Period, signal?: AbortSignal): AsyncGenerator<Sale[]> {
    const leave = await this.start(period, signal);
    try {
      const [first, last] = this.utcWindow(period);
      for (let from = first; from < last; ) {
        const week = addDays(from, 7);
        const to = week < last ? week : last;
        const refs = this.saleRefs(period, from, to);
        for (let i = 0; i < refs.length; i += this.salesPerBatch) {
          const sales = this.loadSales(refs.slice(i, i + this.salesPerBatch));
          if (sales.length) yield sales;
          await nextTurn();
          signal?.throwIfAborted();
        }
        from = to;
      }
    } finally {
      leave();
    }
  }

  /** As vendas do período pagas de `from` até antes de `to` (UTC), em ordem, só com o id. */
  private saleRefs(period: Period, from: string, to: string): SaleRef[] {
    const refs = (mesa: boolean, sql: string): SaleRef[] =>
      (this.db.prepare(sql).all(from, to) as Row[]).map((r) => ({ mesa, id: r.id, closed_at: r.closed_at }));
    return this.inPeriod(
      [
        ...refs(true, "SELECT id, closed_at FROM table_bills WHERE status = 'paga' AND closed_at >= ? AND closed_at < ?"),
        ...refs(false, "SELECT id, closed_at FROM orders WHERE status = 'fechado' AND type != 'mesa' AND closed_at >= ? AND closed_at < ?"),
      ],
      "closed_at",
      period,
    ).sort((x, y) => (x.closed_at < y.closed_at ? -1 : x.closed_at > y.closed_at ? 1 : 0));
  }

  private loadSales(refs: SaleRef[]): Sale[] {
    const sales: Sale[] = [];
    for (const bill of this.deps.bills.getSales(refs.filter((r) => r.mesa).map((r) => r.id))) {
      sales.push(
        this.toSale("mesa", bill.id, bill.closedAt, bill.openedBy, {
          ...bill.totals,
          deliveryFeeCents: 0,
          tipCents: 0,
          items: bill.orders.filter((o) => o.status === "fechado").flatMap((o) => o.items),
        }),
      );
    }
    for (const o of this.deps.orders.getMany(refs.filter((r) => !r.mesa).map((r) => r.id))) {
      sales.push(
        this.toSale(o.type as "balcao" | "delivery", o.id, o.closedAt!, o.createdBy, {
          ...o.totals,
          totalCents: o.totals.totalCents - o.totals.tipCents,
          items: o.items,
        }),
      );
    }
    return sales.sort((x, y) => (x.closedAt < y.closedAt ? -1 : x.closedAt > y.closedAt ? 1 : 0));
  }

  private toSale(
    kind: Sale["kind"],
    id: number,
    closedAt: string,
    userId: number | null,
    v: Omit<Sale, "kind" | "id" | "closedAt" | "date" | "hour" | "weekday" | "userId" | "leafItems">,
  ): Sale {
    const items = v.items.filter((i) => i.status !== "cancelado");
    return {
      kind,
      id,
      closedAt,
      ...localParts(closedAt),
      userId,
      ...v,
      items,
      leafItems: items.flatMap((i) => (i.children.length ? i.children : [i])),
    };
  }

  /** Pagamentos (contas a receber) das vendas. */
  private salePayments(sales: Sale[]): Row[] {
    const billIds = sales.filter((s) => s.kind === "mesa").map((s) => s.id);
    const orderIds = sales.filter((s) => s.kind !== "mesa").map((s) => s.id);
    // Os ids vão como um JSON só: um "?" por venda passaria do limite do SQLite em períodos longos.
    return this.db
      .prepare(
        `SELECT payment_method, amount_cents, fee_cents FROM receivables
         WHERE status != 'cancelada' AND (bill_id IN (SELECT value FROM json_each(?)) OR order_id IN (SELECT value FROM json_each(?)))`,
      )
      .all(JSON.stringify(billIds), JSON.stringify(orderIds)) as Row[];
  }

  /**
   * O que a cozinha consumiu no período, por insumo, do mais caro para o mais barato. São muitas
   * linhas (cada item vendido baixa vários insumos): o miolo do período é somado pelo banco, um mês
   * de cada vez, e só as pontas são lidas linha a linha, para conferir a data local.
   */
  private async consumption(period: Period, signal?: AbortSignal) {
    const totals = new Map<number, { quantity: number; costCents: number }>();
    const add = (rows: Row[]) => {
      for (const r of rows) {
        const e = totals.get(r.ingredient_id) ?? { quantity: 0, costCents: 0 };
        e.quantity -= r.quantity;
        e.costCents -= r.cost_cents;
        totals.set(r.ingredient_id, e);
      }
    };
    const rows = this.db.prepare(
      `SELECT ingredient_id, quantity, cost_cents, created_at FROM ingredient_movements
       WHERE type = 'consumo' AND created_at BETWEEN ? AND ?`,
    );
    const sum = this.db.prepare(
      `SELECT ingredient_id, SUM(quantity) AS quantity, SUM(cost_cents) AS cost_cents
       FROM ingredient_movements INDEXED BY idx_movements_type_date
       WHERE type = 'consumo' AND created_at > ? AND created_at < ? GROUP BY ingredient_id`,
    );
    const [a, b] = this.utcWindow(period);
    const [insideFrom, insideTo] = this.insideWindow(period);
    const edges = insideFrom < insideTo ? [[a, insideFrom], [insideTo, b]] : [[a, b]];
    const leave = await this.start(period, signal);
    try {
      for (const [x, y] of edges) add(this.inPeriod(rows.all(x!, y!) as Row[], "created_at", period));
      for (let start = insideFrom; start < insideTo; ) {
        await nextTurn();
        signal?.throwIfAborted();
        const month = addDays(start.slice(0, 10), 31) + "T99";
        const end = month < insideTo ? month : insideTo;
        add(sum.all(start, end) as Row[]);
        start = end;
      }
    } finally {
      leave();
    }
    const names = new Map((this.db.prepare("SELECT id, name, unit FROM ingredients").all() as Row[]).map((i) => [i.id as number, i]));
    return [...totals.entries()]
      .map(([ingredientId, t]) => ({
        ingredientId,
        name: names.get(ingredientId)!.name as string,
        unit: names.get(ingredientId)!.unit as string,
        quantity: round3(t.quantity),
        costCents: t.costCents,
      }))
      .sort((x, y) => y.costCents - x.costCents || x.name.localeCompare(y.name));
  }

  private movements(period: Period, where: string): Row[] {
    const [a, b] = this.utcWindow(period);
    return this.inPeriod(
      this.db
        .prepare(
          `SELECT m.*, i.name, i.unit FROM ingredient_movements m JOIN ingredients i ON i.id = m.ingredient_id
           WHERE ${where} AND m.created_at BETWEEN ? AND ?`,
        )
        .all(a, b) as Row[],
      "created_at",
      period,
    );
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Média e máximo sem guardar cada valor (num período longo são centenas de milhares). */
class Minutes {
  private count = 0;
  private sum = 0;
  max: number | null = null;

  add(value: number | null): void {
    if (value === null) return;
    this.count++;
    this.sum += value;
    this.max = Math.max(this.max ?? value, value);
  }

  avg(): number | null {
    return this.count ? Math.round((this.sum / this.count) * 10) / 10 : null;
  }
}
