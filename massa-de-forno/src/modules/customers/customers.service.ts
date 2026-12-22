import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError, ForbiddenError, NotFoundError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import { dateOnly } from "../../shared/validation.js";
import { type AuthUser, isAdmin } from "../../shared/auth.js";
import { RateLimiter, tooMany } from "../../http/rate-limit.js";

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

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1).max(L.name),
  phone: phoneSchema.optional(),
  email: z.email().max(L.email).optional(),
  address: z.string().trim().max(L.address).optional(),
  addressNotes: z.string().trim().max(L.addressNotes).optional(),
  birthDate: dateOnly.optional(),
  notes: z.string().trim().max(L.notes).optional(),
});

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
  createdAt: string;
  updatedAt: string;
}

/**
 * O que garçom e caixa recebem do cliente: só o que o atendimento usa (nome para chamar,
 * telefone e endereço para o delivery). Sem e-mail, nascimento, observações nem histórico.
 * (Os pontos de fidelidade ficam em GET /loyalty/customers/:id; a tela ainda não os mostra.)
 */
export interface CustomerContact {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  addressNotes: string | null;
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
  /** Fiado em aberto. */
  openTabCents: number;
}

type Row = Record<string, any>;

export class CustomersService {
  private readonly searches: RateLimiter;

  /** `now` injetável para os testes passarem a janela de 1 min sem esperar. */
  constructor(
    private readonly db: Database,
    opts: { now?: () => number } = {},
  ) {
    this.searches = new RateLimiter({ limit: STAFF_SEARCHES_PER_MINUTE, windowMs: 60_000, now: opts.now });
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
    const where: string[] = [];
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
          `SELECT * FROM customers ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY name` +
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
    if (d.phone) this.ensureUniquePhone(d.phone, viewer);
    const now = nowIso();
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO customers (name, phone, email, address, address_notes, birth_date, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.name,
        d.phone ?? null,
        d.email ?? null,
        d.address ?? null,
        d.addressNotes ?? null,
        d.birthDate ?? null,
        d.notes ?? null,
        now,
        now,
      );
    return this.get(Number(lastInsertRowid), viewer);
  }

  /** Altera; garçom/caixa só alteram cliente ativo (inativo = 404) e recebem o contato. */
  update(id: number, input: z.input<typeof updateCustomerSchema>): Customer;
  update(id: number, input: z.input<typeof updateCustomerSchema>, viewer: AuthUser | undefined): Customer | CustomerContact;
  update(id: number, input: z.input<typeof updateCustomerSchema>, viewer?: AuthUser): Customer | CustomerContact {
    const d = updateCustomerSchema.parse(input);
    this.get(id, viewer); // 404 para garçom/caixa se o cliente está inativo
    const c = this.get(id);
    if (d.phone && d.phone !== c.phone) this.ensureUniquePhone(d.phone, viewer);
    const pick = <T>(value: T | undefined, current: T) => (value === undefined ? current : value);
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
    return this.get(id, viewer);
  }

  /**
   * Resumo do cliente: quantas vezes comprou, quanto gastou, fiado em aberto. Só gestão
   * (garçom/caixa não recebem o histórico de compras do cliente: 403).
   */
  history(id: number, viewer?: AuthUser): CustomerHistory {
    if (isRestricted(viewer)) throw new ForbiddenError("Histórico de compras do cliente: só dono ou gerente");
    this.get(id);
    const sales = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total, MAX(closed_at) AS last FROM (
           SELECT o.id, o.closed_at, (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables r
                                      WHERE r.order_id = o.id AND r.status != 'cancelada') AS total
           FROM orders o WHERE o.customer_id = ? AND o.status = 'fechado' AND o.type != 'mesa'
           UNION ALL
           SELECT b.id, b.closed_at, (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables r
                                      WHERE r.bill_id = b.id AND r.status != 'cancelada') AS total
           FROM table_bills b WHERE b.customer_id = ? AND b.status = 'paga'
         )`,
      )
      .get(id, id) as Row;
    const fiado = this.db
      .prepare(
        "SELECT COALESCE(SUM(amount_cents), 0) AS v FROM receivables WHERE customer_id = ? AND status = 'pendente' AND payment_method = 'fiado'",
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
  return { id: c.id, name: c.name, phone: c.phone, address: c.address, addressNotes: c.addressNotes };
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
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
