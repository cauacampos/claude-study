import { z } from "zod";
import { type Database, transaction } from "../../db/connection.js";
import { ForbiddenError } from "../../shared/errors.js";
import { nowIso } from "../../shared/dates.js";
import type { AuthUser } from "../../shared/auth.js";
import { AUDIT_RETENTION_DAYS, type AuditService } from "../audit/audit.service.js";
import type { CustomersService } from "../customers/customers.service.js";
import type { UsersService } from "../users/users.service.js";

/** Cliente sem compra há mais que isto (ou, se nunca comprou, cadastrado há mais) é anonimizado. */
export const CUSTOMER_RETENTION_DAYS = 365;
/**
 * Pedido online (cardápio, sem cadastro): nome, telefone e endereço só servem para entregar e
 * resolver reclamações. Encerrado há mais que isto, a retenção apaga esses dados (a venda fica).
 */
export const ONLINE_ORDER_RETENTION_DAYS = 90;
/**
 * Pedido do site cancelado sem nunca ter sido aceito (nenhum item foi à cozinha: recusado à mão ou
 * sozinho depois de 2 h). Não houve venda nem entrega e pode ser trote com o telefone de outra
 * pessoa: os dados pessoais saem mais cedo.
 */
export const ONLINE_REJECTED_RETENTION_DAYS = 30;
/** A retenção roda ao subir a API e depois a cada 24 h (ver server.ts). */
export const RETENTION_INTERVAL_MS = 24 * 3600_000;

/** Tamanho máximo do contato do aviso de privacidade (e-mail ou WhatsApp). */
export const PRIVACY_CONTACT_MAX = 120;

/**
 * Trava da retenção automática: se a rodada fosse anonimizar mais que esta fração dos clientes
 * não anonimizados, ou apagar mais que esta fração da trilha, ela não roda sozinha (relógio
 * adiantado, prazo mudado por engano, banco restaurado).
 */
export const RETENTION_MAX_SHARE = 0.2;
/** Folga da trava de relógio (acertos pequenos do NTP não travam). */
export const CLOCK_SLACK_MS = 5 * 60_000;
/** Trava de salto: a data está mais que isto depois da última rodada registrada (relógio adiantado?). */
export const RETENTION_MAX_GAP_DAYS = 30;
/** Piso da trava: até este número de candidatos a rodada nunca trava (base pequena no começo). */
export const RETENTION_GUARD_MIN = 5;

export const PRIVACY_CONTACT_ERROR =
  "Informe um e-mail (ex.: privacidade@restaurante.com.br) ou um telefone/WhatsApp com DDD (ex.: (11) 99999-0000)";

/** E-mail simples, ou telefone com 10 a 13 dígitos (só dígitos, espaço, +, (), . e -). */
export function isValidPrivacyContact(v: string): boolean {
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true;
  if (!/^[+\d\s().-]+$/.test(v)) return false;
  const digits = v.replace(/\D/g, "").length;
  return digits >= 10 && digits <= 13;
}

export const privacyContactSchema = z.object({
  /** E-mail ou telefone/WhatsApp do restaurante. Vazio ou null = sem contato (a página manda falar com a gerência). */
  contact: z
    .string()
    .trim()
    .max(PRIVACY_CONTACT_MAX)
    .refine((v) => v === "" || isValidPrivacyContact(v), PRIVACY_CONTACT_ERROR)
    .nullable(),
});

/** POST /privacy/retention/run: `force` (só o dono) roda mesmo com a trava acionada. */
export const retentionRunSchema = z.object({ force: z.boolean().optional() });

/** GET /public/privacy: o que a página pública do aviso precisa. */
export interface PublicPrivacyInfo {
  contact: string | null;
  customerRetentionDays: number;
}

export interface RetentionResult {
  ranAt: string;
  /** Clientes sem compra antes desta data foram avaliados. */
  cutoff: string;
  anonymized: number;
  /** Pulados: fiado em aberto ou pedido/conta em andamento. */
  skipped: number;
  /** Clientes em que a anonimização deu erro (a rodada continua com os outros). */
  failed: number;
  auditPurged: number;
  sessionsPurged: number;
  /**
   * Pedidos do site limpos nesta rodada (inclui os com fiado em aberto, que só guardam nome e
   * telefone de quem deve; esses entram de novo na conta quando a dívida acaba e o contato sai).
   */
  onlineOrdersCleared: number;
  /**
   * A trava segurou a rodada (nada foi feito). Na execução manual, o dono manda `{ force: true }`
   * para rodar mesmo assim. `candidates` = os que seriam de fato anonimizados (sem bloqueio);
   * `activeCustomers` = clientes não anonimizados (ativos ou não).
   */
  blocked: { reason: RetentionBlockReason; message: string; candidates: number; activeCustomers: number } | null;
}

/**
 * relogio: há rodada registrada depois de agora (desde a última forçada); salto: mais de
 * RETENTION_MAX_GAP_DAYS dias desde a última rodada não futura; volume: anonimizaria mais de
 * RETENTION_MAX_SHARE dos clientes; trilha: a faxina apagaria mais de RETENTION_MAX_SHARE da trilha.
 */
export type RetentionBlockReason = "relogio" | "salto" | "volume" | "trilha";

type Row = Record<string, any>;
const DAY_MS = 24 * 3600_000;

/**
 * Privacidade (LGPD): contato do aviso de privacidade (`app_settings.privacy_contact`) e a
 * retenção automática. A anonimização em si é a de `CustomersService.anonymize` (a mesma do
 * pedido do titular).
 */
export class PrivacyService {
  private readonly now: () => number;

  private readonly guardMin: number;
  constructor(
    private readonly db: Database,
    private readonly deps: { customers: CustomersService; audit: AuditService; users: UsersService },
    /** Relógio injetável (testes da retenção sem esperar um ano). */
    /** `guardMin`: piso da trava de volume (RETENTION_GUARD_MIN); os testes usam 0. */
    opts: { now?: () => number; guardMin?: number } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.guardMin = opts.guardMin ?? RETENTION_GUARD_MIN;
  }

  publicInfo(): PublicPrivacyInfo {
    return { contact: this.contact(), customerRetentionDays: CUSTOMER_RETENTION_DAYS };
  }

  contact(): string | null {
    const r = this.db.prepare("SELECT value FROM app_settings WHERE key = 'privacy_contact'").get() as Row | undefined;
    return r?.value || null;
  }

  /**
   * PUT /settings/privacy-contact (dono/gerente): só e-mail ou telefone/WhatsApp. Entra na trilha
   * com o valor anterior e o novo (é contato institucional do restaurante, não de uma pessoa).
   */
  setContact(input: z.input<typeof privacyContactSchema>, actor: AuthUser): PublicPrivacyInfo {
    const value = privacyContactSchema.parse(input).contact || null;
    return transaction(this.db, () => {
      const before = this.contact();
      this.db
        .prepare(
          `INSERT INTO app_settings (key, value, updated_at) VALUES ('privacy_contact', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(value, nowIso());
      if (before !== value) {
        this.deps.audit.record({
          userId: actor.id,
          action: "privacidade.contato",
          entity: "configuracao",
          details: { from: before, to: value },
        });
      }
      return this.publicInfo();
    });
  }

  /**
   * Pedidos do site (delivery/retirada) terminados antes de `cutoff` (ou criados antes dele e
   * nunca terminados: pedido falso nunca recusado, entregue e nunca pago): tira nome, telefone,
   * endereço, observações e motivos de cancelamento (do pedido e dos itens, texto livre), troco
   * e o código de acompanhamento, e o nome e o motivo de cancelamento da conta a receber.
   * Pedido com fiado em aberto (forma que exige cliente) guarda só nome e telefone de quem deve,
   * até a conta ser paga ou cancelada (perdoada); o resto sai já. Pedido, valores e venda ficam.
   * Cancelado sem nunca ter sido aceito (nenhum item com `sent_at`, sem conta a receber) usa o
   * prazo menor `rejectedCutoff`.
   * Devolve quantos pedidos foram limpos. Roda dentro da transação de quem chama.
   */
  private clearOnlineOrders(cutoff: string, rejectedCutoff: string): number {
    const NEVER_ACCEPTED = `(status = 'cancelado'
                  AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = orders.id AND i.sent_at IS NOT NULL)
                  AND NOT EXISTS (SELECT 1 FROM receivables r WHERE r.order_id = orders.id))`;
    const OPEN_FIADO = `EXISTS (SELECT 1 FROM receivables r JOIN payment_methods m ON m.code = r.payment_method
                        WHERE r.order_id = orders.id AND r.status = 'pendente' AND m.requires_customer = 1)`;
    // O que sai mesmo com fiado em aberto.
    const REST_LEFT = `(delivery_address IS NOT NULL OR tracking_code IS NOT NULL OR notes IS NOT NULL
                  OR change_for_cents IS NOT NULL OR COALESCE(cancel_reason, '(removido)') != '(removido)'
                  OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = orders.id
                             AND (i.notes IS NOT NULL OR COALESCE(i.cancel_reason, '(removido)') != '(removido)'))
                  OR EXISTS (SELECT 1 FROM receivables r JOIN payment_methods m ON m.code = r.payment_method
                             WHERE r.order_id = orders.id
                               AND (COALESCE(r.cancel_reason, '(removido)') != '(removido)'
                                    OR (r.customer_name IS NOT NULL AND NOT (r.status = 'pendente' AND m.requires_customer = 1)))))`;
    const rows = this.db
      .prepare(
        `SELECT id, ${OPEN_FIADO} AS fiado FROM orders
         WHERE source = 'cliente' AND type != 'mesa'
           AND ((status IN ('fechado','cancelado') AND COALESCE(closed_at, updated_at) < ?) OR created_at < ?
                OR (${NEVER_ACCEPTED} AND COALESCE(closed_at, updated_at) < ?))
           AND (${REST_LEFT}
                OR (NOT ${OPEN_FIADO} AND (customer_name IS NOT NULL OR customer_phone IS NOT NULL
                    OR EXISTS (SELECT 1 FROM receivables r WHERE r.order_id = orders.id
                               AND (r.customer_name IS NOT NULL OR COALESCE(r.cancel_reason, '(removido)') != '(removido)')))))`,
      )
      .all(cutoff, cutoff, rejectedCutoff) as { id: number; fiado: number }[];
    const clearRest = this.db.prepare(
      `UPDATE orders SET delivery_address = NULL, notes = NULL, tracking_code = NULL, change_for_cents = NULL,
         cancel_reason = CASE WHEN cancel_reason IS NULL THEN NULL ELSE '(removido)' END WHERE id = ?`,
    );
    const clearContact = this.db.prepare("UPDATE orders SET customer_name = NULL, customer_phone = NULL WHERE id = ?");
    const clearItems = this.db.prepare(
      `UPDATE order_items SET notes = NULL,
         cancel_reason = CASE WHEN cancel_reason IS NULL THEN NULL ELSE '(removido)' END WHERE order_id = ?`,
    );
    // Na conta a receber, o nome só fica na que é a dívida em aberto (fiado pendente).
    const clearReceivables = this.db.prepare(
      `UPDATE receivables SET
         customer_name = CASE WHEN status = 'pendente'
           AND (SELECT requires_customer FROM payment_methods m WHERE m.code = payment_method) = 1
           THEN customer_name ELSE NULL END,
         cancel_reason = CASE WHEN cancel_reason IS NULL THEN NULL ELSE '(removido)' END WHERE order_id = ?`,
    );
    for (const { id, fiado } of rows) {
      clearRest.run(id);
      clearItems.run(id);
      clearReceivables.run(id);
      if (fiado) continue; // quem deve: nome e telefone ficam até pagar ou ser perdoado
      clearContact.run(id);
    }
    return rows.length;
  }

  /**
   * Retenção: anonimiza os clientes sem compra há mais de CUSTOMER_RETENTION_DAYS dias (pula
   * quem tem conta em aberto que exige cliente identificado ou pedido/conta em andamento), apaga
   * a trilha de auditoria com mais de AUDIT_RETENTION_DAYS dias e as sessões de login vencidas.
   * `actor` null = rodada automática (ao subir a API e a cada 24 h).
   *
   * Trava (sem `force`), na ordem:
   * - relogio: alguma rodada registrada depois da última forçada tem hora posterior a agora
   *   (relógio voltou). Uma rodada forçada reinicia a referência: um relógio adiantado uma vez
   *   não trava para sempre;
   * - salto: agora está mais de RETENTION_MAX_GAP_DAYS dias depois da última rodada não futura
   *   (`at <= agora`), também contada a partir da última forçada (relógio adiantado?);
   * - volume: os candidatos que seriam de fato anonimizados (sem `anonymizeBlocker`) passam de
   *   RETENTION_MAX_SHARE dos clientes não anonimizados;
   * - trilha: a faxina apagaria mais de RETENTION_MAX_SHARE dos registros da trilha.
   * Volume e trilha só travam acima do piso `guardMin`. Travada, nada é feito: volta com
   * `blocked` e entra na trilha como "retencao.travada". `force` só o dono (403 para o gerente).
   *
   * Cada cliente é anonimizado na sua própria transação: um erro num não desfaz os outros nem
   * para a rodada (conta em `failed`).
   */
  runRetention(actor: AuthUser | null, input: z.input<typeof retentionRunSchema> = {}, nowMs: number = this.now()): RetentionResult {
    const { force } = retentionRunSchema.parse(input);
    if (force && actor?.role !== "dono") {
      throw new ForbiddenError("Só o dono roda a retenção com a trava acionada");
    }
    const ranAt = new Date(nowMs).toISOString();
    const cutoff = new Date(nowMs - CUSTOMER_RETENTION_DAYS * DAY_MS).toISOString();
    const auditCutoff = new Date(nowMs - AUDIT_RETENTION_DAYS * DAY_MS).toISOString();
    const candidates = this.deps.customers.retentionCandidates(cutoff);
    const eligible = candidates.filter((id) => !this.deps.customers.anonymizeBlocker(id)).length;
    const activeCustomers = this.deps.customers.notAnonymizedCount();
    const empty = { ranAt, cutoff, anonymized: 0, skipped: 0, failed: 0, auditPurged: 0, sessionsPurged: 0, onlineOrdersCleared: 0 };

    if (!force) {
      const blocked = this.guard(ranAt, nowMs, auditCutoff, eligible, activeCustomers);
      if (blocked) {
        return transaction(this.db, () => {
          this.deps.audit.record({
            userId: actor?.id,
            action: "retencao.travada",
            entity: "sistema",
            details: { reason: blocked.reason, candidates: eligible, activeCustomers, automatic: actor === null },
          });
          return { ...empty, blocked: { ...blocked, candidates: eligible, activeCustomers } };
        });
      }
    }

    // Faxina primeiro: os registros desta rodada não podem cair no corte da trilha.
    const onlineCutoff = new Date(nowMs - ONLINE_ORDER_RETENTION_DAYS * DAY_MS).toISOString();
    const onlineRejectedCutoff = new Date(nowMs - ONLINE_REJECTED_RETENTION_DAYS * DAY_MS).toISOString();
    const { auditPurged, sessionsPurged, onlineOrdersCleared } = transaction(this.db, () => ({
      auditPurged: this.deps.audit.purgeOlderThan(auditCutoff),
      sessionsPurged: this.deps.users.purgeExpiredSessions(ranAt),
      onlineOrdersCleared: this.clearOnlineOrders(onlineCutoff, onlineRejectedCutoff),
    }));
    let anonymized = 0;
    let skipped = 0;
    let failed = 0;
    for (const id of candidates) {
      try {
        if (this.deps.customers.anonymizeBlocker(id)) {
          skipped++;
          continue;
        }
        this.deps.customers.anonymize(id, actor, { reason: "retencao" }, { automatic: true });
        anonymized++;
      } catch {
        failed++; // o erro não leva dado do cliente para o log; a contagem vai para a trilha
      }
    }
    return transaction(this.db, () => {
      this.deps.audit.record({
        userId: actor?.id,
        action: "retencao.executar",
        entity: "sistema",
        details: { anonymized, skipped, failed, auditPurged, onlineOrdersCleared, automatic: actor === null, ...(force ? { forced: true } : {}) },
        at: ranAt,
      });
      return { ranAt, cutoff, anonymized, skipped, failed, auditPurged, sessionsPurged, onlineOrdersCleared, blocked: null };
    });
  }

  /** As travas da rodada sem `force` (ver runRetention). null = pode rodar. */
  private guard(
    ranAt: string,
    nowMs: number,
    auditCutoff: string,
    eligible: number,
    activeCustomers: number,
  ): { reason: RetentionBlockReason; message: string } | null {
    const runs = this.deps.audit.runs("retencao.executar");
    let lastForced = -1;
    runs.forEach((r, i) => {
      if (r.forced) lastForced = i;
    });
    const reference = lastForced >= 0 ? runs.slice(lastForced) : runs;
    // Folga de 5 min: um acerto pequeno do NTP logo após uma rodada não é "relógio voltou".
    const limit = new Date(Date.parse(ranAt) + CLOCK_SLACK_MS).toISOString();
    const future = reference.filter((r) => r.at > limit).map((r) => r.at);
    if (future.length) {
      const last = future.reduce((a, b) => (b > a ? b : a));
      return {
        reason: "relogio",
        message: `O relógio do servidor (${ranAt}) está antes da última retenção (${last}). Confira a data e a hora antes de rodar.`,
      };
    }
    const past = reference.map((r) => r.at);
    if (past.length) {
      const last = past.reduce((a, b) => (b > a ? b : a));
      const gapDays = (nowMs - Date.parse(last)) / DAY_MS;
      if (gapDays > RETENTION_MAX_GAP_DAYS) {
        return {
          reason: "salto",
          message:
            `A última retenção foi em ${last}, ${Math.floor(gapDays)} dias antes da data do servidor (${ranAt}); ` +
            `o normal é rodar todo dia. Confira se o relógio não está adiantado antes de rodar.`,
        };
      }
    }
    const pct = Math.round(RETENTION_MAX_SHARE * 100);
    if (eligible > this.guardMin && eligible > activeCustomers * RETENTION_MAX_SHARE) {
      return {
        reason: "volume",
        message:
          `A retenção anonimizaria ${eligible} de ${activeCustomers} cliente(s) (mais de ${pct}%). ` +
          `Confira a data do servidor e o prazo antes de rodar.`,
      };
    }
    const trail = this.deps.audit.purgeStats(auditCutoff);
    if (trail.older > this.guardMin && trail.older > trail.total * RETENTION_MAX_SHARE) {
      return {
        reason: "trilha",
        message:
          `A faxina apagaria ${trail.older} de ${trail.total} registro(s) da trilha de auditoria (mais de ${pct}%). ` +
          `Confira a data do servidor antes de rodar.`,
      };
    }
    return null;
  }
}
