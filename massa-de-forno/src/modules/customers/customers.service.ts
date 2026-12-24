import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { dateOnly } from "../../shared/validation.js";
import { type AuthUser, isAdmin } from "../../shared/auth.js";
import { RateLimiter, tooMany } from "../../http/rate-limit.js";
import { AuditService } from "../audit/audit.service.js";

/** Nome que fica no lugar do cliente anonimizado (cadastro: "Cliente anonimizado #12"). */
export const ANONYMIZED_NAME = "Cliente anonimizado";
/** Texto que fica no lugar das observações e motivos digitados nos registros do cliente anonimizado. */
export const ANONYMIZED_TEXT = "[anonimizado]";

/** Motivo da anonimização (categoria; vai para a trilha). */
export const ANONYMIZE_REASONS = ["pedido_do_titular", "retencao", "outro"] as const;
export type AnonymizeReason = (typeof ANONYMIZE_REASONS)[number];
/** Tamanho máximo do texto opcional do motivo. */
export const ANONYMIZE_NOTE_MAX = 100;

/** Texto com cara de dado pessoal (e-mail, ou 8+ dígitos: telefone, CPF). Não vai para a trilha. */
function looksPersonal(v: string): boolean {
  return /\S+@\S+/.test(v) || /(\d[\s.()\/-]*){8,}/.test(v);
}

export const anonymizeSchema = z.object({
  reason: z.enum(ANONYMIZE_REASONS, { error: "Escolha o motivo: pedido_do_titular, retencao ou outro" }),
  /** Complemento curto, sem dado pessoal (ex.: "pedido por e-mail em 20/12"). */
  note: z
    .string()
    .trim()
    .max(ANONYMIZE_NOTE_MAX, `Texto do motivo com no máximo ${ANONYMIZE_NOTE_MAX} caracteres`)
    .refine((v) => !looksPersonal(v), "O texto do motivo não pode ter telefone, e-mail ou documento (vai para a trilha)")
    .optional()
    .transform((v) => v || undefined),
});

/** O que a fidelidade do cliente perdeu ao revogar o consentimento ou ao anonimizar. */
export interface LoyaltyCleanup {
  /** Carimbos apagados: os pendentes e os de prêmios ainda não resgatados. */
  stampsRemoved: number;
  /** Prêmios não resgatados apagados. */
  rewardsRemoved: number;
  /** Prêmios já resgatados: ficam (ligados ao item do pedido), sem dado pessoal. */
  rewardsKept: number;
}

/**
 * Dica para quem escreve as observações do cliente (a tela mostra a mesma frase): o campo é
 * do atendimento (o salão vê e edita) e não deve guardar dado de saúde (dado sensível, art. 11 da LGPD).
 */
export const CUSTOMER_NOTES_HINT = "Não anote dados de saúde aqui; alergias vão na observação do pedido.";

/** Telefone guardado só com dígitos, para buscar "(11) 99999-0000" e "11999990000" igual. */
export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, "");
}

/** Tamanhos máximos dos textos do cadastro (a tela usa os mesmos). */
export const CUSTOMER_LIMITS = { name: 80, phone: 20, email: 120, address: 200, addressNotes: 100, notes: 300 };

/** Quem não é dono/gerente precisa digitar ao menos isto para buscar (não lista a base toda). */
export const MIN_CUSTOMER_SEARCH = 3;
/** Quantos clientes a busca devolve para quem não é dono/gerente. */
export const STAFF_SEARCH_LIMIT = 10;
/** Busca por telefone só com isto de dígitos ou mais. */
export const PHONE_SEARCH_MIN_DIGITS = 8;
/**
 * Buscas por minuto de cada garçom/caixa (contra varrer a base de clientes trocando o texto
 * da busca). Gestão não tem limite. Contador em memória, por usuário (zera ao reiniciar).
 */
export const STAFF_SEARCHES_PER_MINUTE = 60;

const phoneSchema = z
  .string()
  .trim()
  .max(CUSTOMER_LIMITS.phone)
  .transform(normalizePhone)
  .refine((p) => p.length >= 10 && p.length <= 13, "Telefone deve ter DDD + número (10 a 13 dígitos)");

const L = CUSTOMER_LIMITS;

/**
 * Garçom e caixa cadastram e corrigem nome, telefone, endereço e as observações do cliente.
 * E-mail, aniversário, ativar/desativar o cadastro e marcar consentimento (fidelidade e
 * marketing, também no cadastro) são só da gestão (dono/gerente): 403.
 */
function assertStaffFields(
  viewer: AuthUser | undefined,
  d: { email?: unknown; birthDate?: unknown; active?: unknown; loyaltyConsent?: unknown; marketingConsent?: unknown },
): void {
  if (!isRestricted(viewer)) return;
  const blocked = [
    d.email !== undefined && "e-mail",
    d.birthDate !== undefined && "aniversário",
    d.active !== undefined && "ativar ou desativar o cadastro",
    // `false` não marca nada (é o padrão): só marcar (`true`) é da gestão.
    d.loyaltyConsent === true && "consentimento da fidelidade",
    d.marketingConsent === true && "consentimento de marketing",
  ].filter(Boolean);
  if (blocked.length) throw new ForbiddenError(`Só dono ou gerente alteram: ${blocked.join(", ")}`);
}

const FIELD_LABEL = {
  name: "nome",
  phone: "telefone",
  email: "e-mail",
  address: "endereço",
  addressNotes: "complemento",
  birthDate: "aniversário",
  notes: "observações",
  active: "situação",
} as const;

const blank = (v: unknown) => (v === "" || v === undefined ? null : v);

/** Nomes (em português) dos campos que mudam; `current` null = cadastro novo (campos preenchidos). */
function changedFields(d: Partial<Record<keyof typeof FIELD_LABEL, unknown>>, current: Record<string, unknown> | null): string[] {
  return (Object.keys(FIELD_LABEL) as (keyof typeof FIELD_LABEL)[])
    // Texto vazio conta como vazio (null), dos dois lados: "" no lugar de null não é mudança.
    .filter((k) => d[k] !== undefined && (current ? blank(d[k]) !== blank(current[k]) : blank(d[k]) !== null))
    .map((k) => FIELD_LABEL[k]);
}

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1).max(L.name),
  phone: phoneSchema.optional(),
  email: z.email().max(L.email).optional(),
  address: z.string().trim().max(L.address).optional(),
  addressNotes: z.string().trim().max(L.addressNotes).optional(),
  birthDate: dateOnly.optional(),
  notes: z.string().trim().max(L.notes).optional(),
  /** O cliente aceitou participar da fidelidade (a tela deixa desmarcado por padrão). */
  loyaltyConsent: z.boolean().optional(),
  /** O cliente aceitou receber contato de marketing (só registrado; não há envio). */
  marketingConsent: z.boolean().optional(),
});

/** Liga/desliga consentimentos: true grava a data de agora (se ainda não havia), false apaga. */
export const consentsSchema = z
  .object({ loyalty: z.boolean().optional(), marketing: z.boolean().optional() })
  .refine((v) => v.loyalty !== undefined || v.marketing !== undefined, "Informe loyalty e/ou marketing");

export const updateCustomerSchema = z.object({
  name: z.string().trim().min(1).max(L.name).optional(),
  phone: phoneSchema.nullable().optional(),
  email: z.email().max(L.email).nullable().optional(),
  address: z.string().trim().max(L.address).nullable().optional(),
  addressNotes: z.string().trim().max(L.addressNotes).nullable().optional(),
  birthDate: dateOnly.nullable().optional(),
  notes: z.string().trim().max(L.notes).nullable().optional(),
  active: z.boolean().optional(),
});

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  addressNotes: string | null;
  birthDate: string | null;
  notes: string | null;
  active: boolean;
  /** Data do consentimento para a fidelidade (null = sem consentimento). */
  loyaltyConsentAt: string | null;
  /** Data do consentimento para marketing (null = sem consentimento). */
  marketingConsentAt: string | null;
  /** Anonimizado (pedido do titular ou retenção): sem contato, não volta a ser usado. */
  anonymizedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /customers/:id/export (LGPD art. 18): tudo o que o sistema guarda do cliente. */
export interface CustomerExport {
  exportedAt: string;
  customer: Customer;
  consents: { loyalty: string | null; marketing: string | null };
  loyalty: {
    stamps: { orderId: number | null; billId: number | null; amountCents: number; createdAt: string; rewardId: number | null }[];
    rewards: { id: number; productName: string; status: string; expiresAt: string | null; createdAt: string; redeemedAt: string | null }[];
  };
  history: CustomerHistory;
  orders: {
    id: number;
    type: string;
    status: string;
    customerName: string | null;
    customerPhone: string | null;
    deliveryAddress: string | null;
    createdAt: string;
    closedAt: string | null;
    items: { product: string; quantity: number; unitPriceCents: number; status: string }[];
    paidCents: number;
  }[];
  bills: { id: number; status: string; customerName: string | null; openedAt: string; closedAt: string | null; paidCents: number }[];
  /** Comandas individuais ligadas ao cliente, com o valor pago em cada uma. */
  tabs: { id: number; billId: number; label: string; createdAt: string; paidCents: number }[];
  receivables: { id: number; paymentMethod: string; amountCents: number; status: string; dueDate: string; createdAt: string }[];
}

/**
 * O que garçom e caixa recebem do cliente: só o que o atendimento usa (nome para chamar,
 * telefone e endereço para o delivery) e as observações do atendimento (o salão vê e edita).
 * Sem e-mail, nascimento, situação nem histórico.
 * (Os pontos de fidelidade ficam em GET /loyalty/customers/:id; a tela ainda não os mostra.)
 */
export interface CustomerContact {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  addressNotes: string | null;
  /** Observações do atendimento (ex.: "prefere sem cebola"): o salão vê e edita. */
  notes: string | null;
}

/** Detalhe do cliente (GET /customers/:id): gestão recebe tudo e o histórico. */
export type CustomerDetail = (Customer & { history: CustomerHistory }) | CustomerContact;

/** Tamanho máximo do texto de busca (`q`). */
export const CUSTOMER_SEARCH_MAX = 80;

export const customerListSchema = z.object({
  q: z.string().max(CUSTOMER_SEARCH_MAX, `Busca com no máximo ${CUSTOMER_SEARCH_MAX} caracteres`).optional(),
  includeInactive: z.boolean().optional(),
});

export interface CustomerHistory {
  /** Vendas pagas ligadas ao cliente: pedidos de balcão/delivery e contas de mesa. */
  purchases: number;
  totalSpentCents: number;
  averageTicketCents: number;
  lastPurchaseAt: string | null;
  /** Em aberto em formas que exigem cliente identificado (`requires_customer`, ex.: fiado). */
  openTabCents: number;
}

type Row = Record<string, any>;

export class CustomersService {
  private readonly searches: RateLimiter;
  private readonly audit: AuditService;

  /** `now` injetável para os testes passarem a janela de 1 min sem esperar. */
  constructor(
    private readonly db: Database,
    opts: { now?: () => number; audit?: AuditService } = {},
  ) {
    this.searches = new RateLimiter({ limit: STAFF_SEARCHES_PER_MINUTE, windowMs: 60_000, now: opts.now });
    this.audit = opts.audit ?? new AuditService(db);
  }

  /**
   * Busca por nome ou telefone: GET /customers?q=ana ou ?q=11999990000
   * `viewer`: quem pede. Só dono/gerente lista a base inteira e os inativos; os demais
   * (garçom, caixa) precisam digitar ao menos MIN_CUSTOMER_SEARCH letras ou números e recebem
   * no máximo STAFF_SEARCH_LIMIT clientes ativos (minimização: veem o cliente que estão
   * atendendo, não a base de nomes, telefones e endereços).
   * Telefone só entra na busca com PHONE_SEARCH_MIN_DIGITS dígitos ou mais (um pedaço curto
   * de número casaria com muita gente). Garçom e caixa recebem só o contato (CustomerContact)
   * e fazem no máximo STAFF_SEARCHES_PER_MINUTE buscas por minuto (passou disso, 429).
   */
  list(input?: z.input<typeof customerListSchema>): Customer[];
  list(input: z.input<typeof customerListSchema>, viewer: AuthUser | undefined): (Customer | CustomerContact)[];
  list(input: z.input<typeof customerListSchema> = {}, viewer?: AuthUser): (Customer | CustomerContact)[] {
    const filters = customerListSchema.parse(input);
    const restricted = isRestricted(viewer);
    if (restricted) {
      const wait = this.searches.hit(`user:${viewer!.id}`);
      if (wait > 0) tooMany(`Muitas buscas de clientes. Tente de novo em ${wait} s.`, wait);
    }
    const q = filters.q?.trim() ?? "";
    if (restricted && q.replace(/[^\p{L}\p{N}]/gu, "").length < MIN_CUSTOMER_SEARCH) {
      throw new AppError(`Digite ao menos ${MIN_CUSTOMER_SEARCH} letras ou números para buscar`);
    }
    // Anonimizado não aparece em busca nenhuma (nem para a gestão, nem com includeInactive).
    const where: string[] = ["anonymized_at IS NULL"];
    const params: string[] = [];
    if (!filters.includeInactive || restricted) where.push("active = 1");
    if (q) {
      const digits = normalizePhone(q);
      // % e _ digitados são texto, não curinga do LIKE
      const like = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
      const byPhone = digits.length >= PHONE_SEARCH_MIN_DIGITS;
      where.push(byPhone ? "(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')" : "name LIKE ? ESCAPE '\\'");
      params.push(like(q));
      if (byPhone) params.push(like(digits));
    }
    return (
      this.db
        .prepare(
          `SELECT * FROM customers WHERE ${where.join(" AND ")} ORDER BY name` +
            (restricted ? ` LIMIT ${STAFF_SEARCH_LIMIT}` : ""),
        )
        .all(...params) as Row[]
    ).map((r) => viewFor(toCustomer(r), viewer));
  }

  /**
   * Cliente pelo id. Sem `viewer` (uso interno: pedidos, contas, fidelidade): o cadastro
   * inteiro. Com `viewer` garçom/caixa: só cliente ativo (inativo dá 404, como se não
   * existisse) e só o contato (CustomerContact). Gestão vê tudo.
   */
  get(id: number): Customer;
  get(id: number, viewer: AuthUser | undefined): Customer | CustomerContact;
  get(id: number, viewer?: AuthUser): Customer | CustomerContact {
    const row = this.db.prepare("SELECT * FROM customers WHERE id = ?").get(id) as Row | undefined;
    if (!row || (isRestricted(viewer) && row.active !== 1)) throw new NotFoundError("Cliente", id);
    return viewFor(toCustomer(row), viewer);
  }

  /** GET /customers/:id: gestão recebe o cadastro e o histórico; garçom/caixa, o contato. */
  detail(id: number, viewer?: AuthUser): CustomerDetail {
    const c = this.get(id, viewer);
    return isRestricted(viewer) ? c : { ...(c as Customer), history: this.history(id, viewer) };
  }

  findByPhone(phone: string): Customer | null {
    const row = this.db.prepare("SELECT * FROM customers WHERE phone = ?").get(normalizePhone(phone)) as Row | undefined;
    return row ? toCustomer(row) : null;
  }

  /** Cadastra; garçom/caixa recebem de volta só o contato. */
  create(input: z.input<typeof createCustomerSchema>): Customer;
  create(input: z.input<typeof createCustomerSchema>, viewer: AuthUser | undefined): Customer | CustomerContact;
  create(input: z.input<typeof createCustomerSchema>, viewer?: AuthUser): Customer | CustomerContact {
    const d = createCustomerSchema.parse(input);
    assertStaffFields(viewer, d);
    if (d.phone) this.ensureUniquePhone(d.phone, viewer);
    const now = nowIso();
    return transaction(this.db, () => {
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO customers (name, phone, email, address, address_notes, birth_date, notes,
                                  loyalty_consent_at, marketing_consent_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          d.name,
          d.phone ?? null,
          d.email ?? null,
          d.address ?? null,
          d.addressNotes ?? null,
          d.birthDate ?? null,
          d.notes ?? null,
          d.loyaltyConsent ? now : null,
          d.marketingConsent ? now : null,
          now,
          now,
        );
      const id = Number(lastInsertRowid);
      // Trilha: quem cadastrou e quais campos vieram preenchidos (nunca os valores).
      const fields = changedFields(d, null);
      this.audit.record({ userId: viewer?.id ?? null, action: "cliente.cadastrar", entity: "cliente", entityId: id, details: { fields } });
      if (d.loyaltyConsent) this.recordConsent(id, "consentimento.fidelidade", true, viewer);
      if (d.marketingConsent) this.recordConsent(id, "consentimento.marketing", true, viewer);
      return this.get(id, viewer);
    });
  }

  /** Altera; garçom/caixa só alteram cliente ativo (inativo = 404) e recebem o contato. */
  update(id: number, input: z.input<typeof updateCustomerSchema>): Customer;
  update(id: number, input: z.input<typeof updateCustomerSchema>, viewer: AuthUser | undefined): Customer | CustomerContact;
  update(id: number, input: z.input<typeof updateCustomerSchema>, viewer?: AuthUser): Customer | CustomerContact {
    const d = updateCustomerSchema.parse(input);
    this.get(id, viewer); // 404 para garçom/caixa se o cliente está inativo
    assertStaffFields(viewer, d);
    const c = this.get(id);
    // Anonimizado não volta: nem reativar, nem receber dados de novo (vira um cadastro novo).
    if (c.anonymizedAt) throw new ConflictError("Cliente anonimizado não pode ser alterado; cadastre-o de novo se ele voltar");
    if (d.phone && d.phone !== c.phone) this.ensureUniquePhone(d.phone, viewer);
    const pick = <T>(value: T | undefined, current: T) => (value === undefined ? current : value);
    const fields = changedFields(d, c as unknown as Record<string, unknown>);
    return transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE customers SET name = ?, phone = ?, email = ?, address = ?, address_notes = ?, birth_date = ?, notes = ?,
                                active = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          d.name ?? c.name,
          pick(d.phone, c.phone),
          pick(d.email, c.email),
          pick(d.address, c.address),
          pick(d.addressNotes, c.addressNotes),
          pick(d.birthDate, c.birthDate),
          pick(d.notes, c.notes),
          (d.active ?? c.active) ? 1 : 0,
          nowIso(),
          id,
        );
      // Trilha: quem editou e quais campos mudaram (nunca os valores: são dado pessoal).
      if (fields.length) {
        this.audit.record({ userId: viewer?.id ?? null, action: "cliente.editar", entity: "cliente", entityId: id, details: { fields } });
      }
      return this.get(id, viewer);
    });
  }

  /**
   * Resumo do cliente: quantas vezes comprou, quanto gastou, fiado em aberto. Conta de mesa paga
   * conta se a conta é dele ou se tem pedido dele (`orders.customer_id`). Só gestão
   * (garçom/caixa não recebem o histórico de compras do cliente: 403).
   */
  history(id: number, viewer?: AuthUser): CustomerHistory {
    if (isRestricted(viewer)) throw new ForbiddenError("Histórico de compras do cliente: só dono ou gerente");
    this.get(id);
    // O "+" impede o SQLite de buscar pelo status (quase tudo é venda paga): vai pelo cliente.
    const sales = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total, MAX(closed_at) AS last FROM (
           SELECT o.id, o.closed_at, (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables r
                                      WHERE r.order_id = o.id AND r.status != 'cancelada') AS total
           FROM orders o WHERE o.customer_id = ? AND +o.status = 'fechado' AND o.type != 'mesa'
           UNION ALL
           SELECT b.id, b.closed_at, (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables r
                                      WHERE r.bill_id = b.id AND r.status != 'cancelada') AS total
           FROM table_bills b
           WHERE +b.status = 'paga'
             AND b.id IN (SELECT id FROM table_bills WHERE customer_id = ? UNION SELECT bill_id FROM orders WHERE customer_id = ?)
         )`,
      )
      .get(id, id, id) as Row;
    const fiado = this.db
      .prepare(
        `SELECT COALESCE(SUM(r.amount_cents), 0) AS v FROM receivables r
         JOIN payment_methods m ON m.code = r.payment_method
         WHERE r.customer_id = ? AND r.status = 'pendente' AND m.requires_customer = 1`,
      )
      .get(id) as Row;
    return {
      purchases: sales.n,
      totalSpentCents: sales.total,
      averageTicketCents: sales.n ? Math.round(sales.total / sales.n) : 0,
      lastPurchaseAt: sales.last,
      openTabCents: fiado.v,
    };
  }

  // -------------------------------------------------------------------------
  // LGPD: consentimentos e direitos do titular (art. 18). Só dono/gerente (rotas).
  // -------------------------------------------------------------------------

  /** O cliente aceitou a fidelidade (e não foi anonimizado)? Usado ao dar carimbo e no resgate. */
  hasLoyaltyConsent(id: number): boolean {
    const r = this.db.prepare("SELECT loyalty_consent_at, anonymized_at FROM customers WHERE id = ?").get(id) as Row | undefined;
    return !!r && r.loyalty_consent_at !== null && r.anonymized_at === null;
  }

  /**
   * Liga/desliga os consentimentos. Ligar grava a data de agora (se já estava ligado, mantém a
   * data original); desligar apaga. Cada mudança entra na trilha. Revogar a fidelidade apaga na
   * hora os carimbos pendentes e os prêmios não resgatados (os resgatados ficam: são parte da
   * venda), e a trilha guarda quantos. Recusa (409) enquanto houver prêmio dele num pedido em
   * andamento (a tela mostra antes o que será apagado: `loyaltyCleanupPreview`).
   */
  setConsents(id: number, input: z.input<typeof consentsSchema>, actor: AuthUser | null): Customer {
    const d = consentsSchema.parse(input);
    return transaction(this.db, () => {
      const c = this.get(id);
      if (c.anonymizedAt) throw new ConflictError("Cliente anonimizado não pode dar consentimento");
      const now = nowIso();
      const apply = (value: boolean | undefined, current: string | null, column: string, action: "consentimento.fidelidade" | "consentimento.marketing") => {
        if (value === undefined || value === (current !== null)) return;
        this.db.prepare(`UPDATE customers SET ${column} = ?, updated_at = ? WHERE id = ?`).run(value ? now : null, now, id);
        let cleanup: LoyaltyCleanup | undefined;
        if (action === "consentimento.fidelidade" && !value) {
          if (this.hasRewardInProgress(id)) {
            throw new ConflictError(
              "O cliente tem um prêmio da fidelidade num pedido em andamento: feche ou cancele o pedido (ou tire o item do prêmio) antes de revogar",
            );
          }
          cleanup = this.clearLoyalty(id);
        }
        this.recordConsent(id, action, value, actor ?? undefined, cleanup);
      };
      apply(d.loyalty, c.loyaltyConsentAt, "loyalty_consent_at", "consentimento.fidelidade");
      apply(d.marketing, c.marketingConsentAt, "marketing_consent_at", "consentimento.marketing");
      return this.get(id);
    });
  }

  /**
   * Exporta tudo o que o sistema guarda do cliente (LGPD art. 18, acesso): cadastro,
   * consentimentos, carimbos e prêmios da fidelidade, resumo, pedidos (com itens), contas de
   * mesa, comandas (com o valor pago em cada uma) e pagamentos ligados a ele. Fica na trilha (quem exportou e quando).
   */
  export(id: number, actor: AuthUser | null): CustomerExport {
    return transaction(this.db, () => {
      const customer = this.get(id);
      const paid = (col: "order_id" | "bill_id", v: number) =>
        (this.db
          .prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS v FROM receivables WHERE ${col} = ? AND status != 'cancelada'`)
          .get(v) as Row).v as number;
      const orders = (this.db.prepare("SELECT * FROM orders WHERE customer_id = ? ORDER BY id").all(id) as Row[]).map((o) => ({
        id: o.id,
        type: o.type,
        status: o.status,
        customerName: o.customer_name,
        customerPhone: o.customer_phone,
        deliveryAddress: o.delivery_address,
        createdAt: o.created_at,
        closedAt: o.closed_at,
        items: (
          this.db
            .prepare(
              `SELECT p.name, i.quantity, i.unit_price_cents, i.status FROM order_items i JOIN products p ON p.id = i.product_id
               WHERE i.order_id = ? AND i.parent_item_id IS NULL ORDER BY i.id`,
            )
            .all(o.id) as Row[]
        ).map((i) => ({ product: i.name, quantity: i.quantity, unitPriceCents: i.unit_price_cents, status: i.status })),
        paidCents: paid("order_id", o.id),
      }));
      const bills = (this.db.prepare("SELECT * FROM table_bills WHERE customer_id = ? ORDER BY id").all(id) as Row[]).map((b) => ({
        id: b.id,
        status: b.status,
        customerName: b.customer_name,
        openedAt: b.opened_at,
        closedAt: b.closed_at,
        paidCents: paid("bill_id", b.id),
      }));
      const tabs = (this.db.prepare("SELECT * FROM bill_tabs WHERE customer_id = ? ORDER BY id").all(id) as Row[]).map((t) => ({
        id: t.id,
        billId: t.bill_id,
        label: t.label,
        createdAt: t.created_at,
        paidCents: (
          this.db
            .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS v FROM receivables WHERE tab_id = ? AND status != 'cancelada'")
            .get(t.id) as Row
        ).v as number,
      }));
      const receivables = (this.db.prepare("SELECT * FROM receivables WHERE customer_id = ? ORDER BY id").all(id) as Row[]).map((r) => ({
        id: r.id,
        paymentMethod: r.payment_method,
        amountCents: r.amount_cents,
        status: r.status,
        dueDate: r.due_date,
        createdAt: r.created_at,
      }));
      const stamps = (this.db.prepare("SELECT * FROM loyalty_stamps WHERE customer_id = ? ORDER BY id").all(id) as Row[]).map((r) => ({
        orderId: r.order_id,
        billId: r.bill_id,
        amountCents: r.amount_cents,
        createdAt: r.created_at,
        rewardId: r.reward_id,
      }));
      const rewards = (
        this.db
          .prepare(
            `SELECT r.*, p.name AS product_name FROM loyalty_rewards r JOIN products p ON p.id = r.product_id
             WHERE r.customer_id = ? ORDER BY r.id`,
          )
          .all(id) as Row[]
      ).map((r) => ({
        id: r.id,
        productName: r.product_name,
        status: r.status,
        expiresAt: r.expires_at,
        createdAt: r.created_at,
        redeemedAt: r.redeemed_at,
      }));
      this.audit.record({ userId: actor?.id, action: "cliente.exportar", entity: "cliente", entityId: id });
      return {
        exportedAt: nowIso(),
        customer,
        consents: { loyalty: customer.loyaltyConsentAt, marketing: customer.marketingConsentAt },
        loyalty: { stamps, rewards },
        history: this.history(id),
        orders,
        bills,
        tabs,
        receivables,
      };
    });
  }

  /**
   * Anonimiza o cliente (LGPD art. 18, eliminação), sem apagar vendas nem contas:
   * - cadastro: nome vira "Cliente anonimizado #id"; telefone, e-mail, endereço, complemento,
   *   nascimento, observações e consentimentos são apagados; `active = 0`; `anonymized_at`;
   * - fidelidade: carimbos pendentes e prêmios não resgatados são apagados; os prêmios já
   *   resgatados ficam (ligados ao item do pedido em que saíram), sem dado pessoal;
   * - cópias de contato nos pedidos (nome, telefone, endereço), contas de mesa, comandas e
   *   contas a receber ligados a ele viram "Cliente anonimizado" / vazio; observações e motivos
   *   digitados nesses registros (pedidos, itens, contas de mesa, contas a receber) viram
   *   "[anonimizado]". Valores ficam.
   * Recusa (409) com conta pendente em forma que exige cliente identificado (fiado: a dívida
   * precisa de alguém para ser cobrada) ou com pedido/conta em andamento (o delivery ainda
   * precisa do endereço). Manual: só o **dono**, com motivo (`anonymizeSchema`); `automatic` =
   * retenção. Tudo numa transação; a trilha guarda o motivo e o que a fidelidade perdeu.
   */
  anonymize(
    id: number,
    actor: AuthUser | null,
    input: z.input<typeof anonymizeSchema>,
    opts: { automatic?: boolean } = {},
  ): Customer {
    const d = anonymizeSchema.parse(input);
    if (!opts.automatic && actor?.role !== "dono") throw new ForbiddenError("Só o dono anonimiza um cliente");
    return transaction(this.db, () => {
      const c = this.get(id);
      if (c.anonymizedAt) throw new ConflictError(`Cliente ${id} já foi anonimizado`);
      const blocker = this.anonymizeBlocker(id);
      if (blocker) throw new ConflictError(blocker);
      const now = nowIso();
      this.db
        .prepare(
          `UPDATE customers SET name = ?, phone = NULL, email = NULL, address = NULL, address_notes = NULL, birth_date = NULL,
             notes = NULL, loyalty_consent_at = NULL, marketing_consent_at = NULL, active = 0, anonymized_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(`${ANONYMIZED_NAME} #${id}`, now, now, id);
      const loyalty = this.clearLoyalty(id);
      // Texto digitado (observação, motivo) pode citar a pessoa: troca pelo marcador, se havia algo.
      const text = (col: string) => `${col} = CASE WHEN ${col} IS NULL THEN NULL ELSE '${ANONYMIZED_TEXT}' END`;
      this.db
        .prepare(
          `UPDATE order_items SET ${text("notes")}, ${text("cancel_reason")}
           WHERE order_id IN (SELECT id FROM orders WHERE customer_id = ?)`,
        )
        .run(id);
      this.db
        .prepare(
          `UPDATE orders SET customer_name = ?, customer_phone = NULL, delivery_address = NULL, ${text("notes")}, ${text("cancel_reason")}
           WHERE customer_id = ?`,
        )
        .run(ANONYMIZED_NAME, id);
      this.db.prepare(`UPDATE table_bills SET customer_name = ?, ${text("notes")} WHERE customer_id = ?`).run(ANONYMIZED_NAME, id);
      this.db.prepare("UPDATE bill_tabs SET label = ? WHERE customer_id = ?").run(ANONYMIZED_NAME, id);
      this.db
        .prepare(`UPDATE receivables SET customer_name = ?, ${text("notes")}, ${text("cancel_reason")} WHERE customer_id = ?`)
        .run(ANONYMIZED_NAME, id);
      this.audit.record({
        userId: actor?.id,
        action: "cliente.anonimizar",
        entity: "cliente",
        entityId: id,
        details: {
          reason: d.reason,
          ...(d.note ? { note: d.note } : {}),
          ...(opts.automatic ? { automatic: true } : {}),
          ...loyalty,
        },
        at: now,
      });
      return this.get(id);
    });
  }

  /** Prêmio do cliente resgatado num pedido que ainda não foi fechado nem cancelado. */
  private hasRewardInProgress(id: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM loyalty_rewards r JOIN orders o ON o.id = r.order_id
         WHERE r.customer_id = ? AND r.status = 'resgatado' AND o.status NOT IN ('fechado','cancelado') LIMIT 1`,
      )
      .get(id);
  }

  /** O que `clearLoyalty` apagaria agora (a tela mostra antes de revogar a fidelidade). */
  loyaltyCleanupPreview(id: number): LoyaltyCleanup {
    const notRedeemed = "SELECT id FROM loyalty_rewards WHERE customer_id = ? AND status != 'resgatado'";
    const n = (sql: string, ...p: number[]) => (this.db.prepare(sql).get(...p) as Row).n as number;
    return {
      stampsRemoved: n(
        `SELECT COUNT(*) AS n FROM loyalty_stamps WHERE customer_id = ? AND (reward_id IS NULL OR reward_id IN (${notRedeemed}))`,
        id,
        id,
      ),
      rewardsRemoved: n("SELECT COUNT(*) AS n FROM loyalty_rewards WHERE customer_id = ? AND status != 'resgatado'", id),
      rewardsKept: n("SELECT COUNT(*) AS n FROM loyalty_rewards WHERE customer_id = ? AND status = 'resgatado'", id),
    };
  }

  /**
   * Apaga da fidelidade do cliente o que ainda não virou venda: carimbos pendentes e prêmios
   * não resgatados (com os carimbos que os formaram). Prêmios resgatados ficam.
   */
  private clearLoyalty(id: number): LoyaltyCleanup {
    const notRedeemed = "SELECT id FROM loyalty_rewards WHERE customer_id = ? AND status != 'resgatado'";
    const stampsRemoved = Number(
      this.db
        .prepare(`DELETE FROM loyalty_stamps WHERE customer_id = ? AND (reward_id IS NULL OR reward_id IN (${notRedeemed}))`)
        .run(id, id).changes,
    );
    const rewardsRemoved = Number(
      this.db.prepare("DELETE FROM loyalty_rewards WHERE customer_id = ? AND status != 'resgatado'").run(id).changes,
    );
    const rewardsKept = (
      this.db.prepare("SELECT COUNT(*) AS n FROM loyalty_rewards WHERE customer_id = ? AND status = 'resgatado'").get(id) as Row
    ).n as number;
    return { stampsRemoved, rewardsRemoved, rewardsKept };
  }

  /**
   * Motivo para não anonimizar agora (ou null): conta pendente em forma que exige cliente
   * identificado (`requires_customer`, ex.: fiado), pedido ou conta de mesa em andamento. A conta
   * de mesa é dele se está no nome dele ou se tem comanda ou pedido dele; se foi juntada a outra,
   * vale a conta final.
   */
  anonymizeBlocker(id: number): string | null {
    if (this.history(id).openTabCents > 0) {
      return "Cliente tem conta em aberto que exige cliente identificado (ex.: fiado): receba ou cancele antes de anonimizar";
    }
    const active = this.db
      .prepare(
        `WITH RECURSIVE bill(id) AS (
           SELECT id FROM table_bills WHERE customer_id = ?1
           UNION SELECT bill_id FROM bill_tabs WHERE customer_id = ?1
           UNION SELECT bill_id FROM orders WHERE customer_id = ?1 AND bill_id IS NOT NULL
           UNION SELECT b.merged_into_bill_id FROM bill JOIN table_bills b ON b.id = bill.id
             WHERE +b.status = 'unida' AND b.merged_into_bill_id IS NOT NULL
         )
         SELECT 1 FROM orders WHERE customer_id = ?1 AND status NOT IN ('fechado','cancelado')
         UNION ALL SELECT 1 FROM bill JOIN table_bills b ON b.id = bill.id WHERE +b.status = 'aberta' LIMIT 1`,
      )
      .get(id);
    return active ? "Cliente tem pedido ou conta de mesa em andamento: feche-os antes de anonimizar" : null;
  }

  /** Clientes não anonimizados, ativos ou não (base da trava de volume da retenção). */
  notAnonymizedCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE anonymized_at IS NULL").get() as Row).n;
  }

  /**
   * Retenção: clientes ainda não anonimizados cuja última venda ligada a eles (pedido de
   * balcão/delivery fechado, conta de mesa encerrada dele ou com comanda ou pedido dele, ou
   * pagamento ligado a ele) — ou o cadastro, se nunca compraram — é anterior a `cutoffIso`.
   * - Cadastro mais novo que o corte nunca entra.
   * - Conta juntada a outra vale pela conta final.
   * - Conta cancelada conta como visita: ela fecha vazia quando os pedidos vão para outra mesa.
   * A última venda de todos sai numa passada só: procurar cliente por cliente prendia a API por
   * minutos com o histórico grande (a retenção roda ao subir e a cada 24 h).
   */
  retentionCandidates(cutoffIso: string): number[] {
    return (
      this.db
        .prepare(
          `WITH RECURSIVE merged(id, into_id) AS (
             SELECT id, merged_into_bill_id FROM table_bills WHERE status = 'unida' AND merged_into_bill_id IS NOT NULL
             UNION SELECT m.id, b.merged_into_bill_id FROM merged m JOIN table_bills b ON b.id = m.into_id
               WHERE +b.status = 'unida' AND b.merged_into_bill_id IS NOT NULL
           ),
           link(customer_id, bill_id) AS (
             SELECT customer_id, id FROM table_bills WHERE customer_id IS NOT NULL
             UNION ALL SELECT customer_id, bill_id FROM bill_tabs WHERE customer_id IS NOT NULL
             UNION ALL SELECT customer_id, bill_id FROM orders WHERE customer_id IS NOT NULL AND bill_id IS NOT NULL
           )
           SELECT c.id FROM customers c
           LEFT JOIN (
             SELECT customer_id, MAX(at) AS last FROM (
               SELECT customer_id, closed_at AS at FROM orders WHERE status = 'fechado' AND type != 'mesa'
               UNION ALL SELECT l.customer_id, b.closed_at FROM link l JOIN table_bills b ON b.id = l.bill_id WHERE +b.status IN ('paga','cancelada')
               UNION ALL SELECT l.customer_id, b.closed_at FROM link l JOIN merged m ON m.id = l.bill_id
                 JOIN table_bills b ON b.id = m.into_id WHERE +b.status IN ('paga','cancelada')
               UNION ALL SELECT customer_id, created_at FROM receivables WHERE status != 'cancelada'
             ) WHERE customer_id IS NOT NULL GROUP BY customer_id
           ) sale ON sale.customer_id = c.id
           WHERE c.anonymized_at IS NULL AND c.created_at < ?1 AND COALESCE(sale.last, c.created_at) < ?1
           ORDER BY c.id`,
        )
        .all(cutoffIso) as Row[]
    ).map((r) => r.id);
  }

  private recordConsent(
    id: number,
    action: "consentimento.fidelidade" | "consentimento.marketing",
    granted: boolean,
    actor: AuthUser | undefined,
    cleanup?: LoyaltyCleanup,
  ): void {
    this.audit.record({ userId: actor?.id, action, entity: "cliente", entityId: id, details: { granted, ...cleanup } });
  }

  /**
   * Telefone repetido: 409. Gestão recebe o nome e o id do cliente que já tem o número;
   * garçom/caixa, só "Telefone já cadastrado" (senão o cadastro viraria uma consulta de
   * "de quem é este telefone", inclusive de cliente inativo).
   */
  private ensureUniquePhone(phone: string, viewer?: AuthUser): void {
    const other = this.findByPhone(phone);
    if (!other) return;
    if (isRestricted(viewer)) throw new AppError("Telefone já cadastrado", 409);
    throw new AppError(`Telefone já cadastrado para "${other.name}" (cliente ${other.id})`, 409);
  }
}

/** Quem pede e não é dono/gerente (garçom, caixa): recebe o mínimo. */
function isRestricted(viewer?: AuthUser): boolean {
  return !!viewer && !isAdmin(viewer);
}

function viewFor(c: Customer, viewer?: AuthUser): Customer | CustomerContact {
  if (!isRestricted(viewer)) return c;
  return { id: c.id, name: c.name, phone: c.phone, address: c.address, addressNotes: c.addressNotes, notes: c.notes };
}

function toCustomer(r: Row): Customer {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    addressNotes: r.address_notes,
    birthDate: r.birth_date,
    notes: r.notes,
    active: r.active === 1,
    loyaltyConsentAt: r.loyalty_consent_at,
    marketingConsentAt: r.marketing_consent_at,
    anonymizedAt: r.anonymized_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
