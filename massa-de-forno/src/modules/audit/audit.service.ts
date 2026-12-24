import { z } from "zod";
import type { Database } from "../../db/connection.js";
import { AppError } from "../../shared/errors.js";
import { addDays, localParts, nowIso } from "../../shared/dates.js";
import { dateOnly } from "../../shared/validation.js";

/**
 * Por quanto tempo a trilha é guardada (a faxina roda junto com a retenção de clientes): 5 anos,
 * o mesmo horizonte dos registros fiscais e financeiros que ela explica (confirmar com o contador).
 */
export const AUDIT_RETENTION_DAYS = 5 * 365;

/** Tamanho máximo do JSON de `details` (a trilha guarda ids e valores, não textos livres). */
export const AUDIT_DETAILS_MAX = 500;

/** Ações registradas na trilha (a tela usa a mesma lista nos filtros). */
export const AUDIT_ACTIONS = [
  "usuario.criar",
  "usuario.editar",
  "usuario.perfil",
  "usuario.desativar",
  "usuario.ativar",
  "usuario.senha",
  "usuario.desbloquear",
  "rede.liberar",
  "pedido.cancelar",
  "item.cancelar",
  "desconto.pedido",
  "desconto.conta",
  "caixa.abrir",
  "caixa.fechar",
  "cliente.cadastrar",
  "cliente.editar",
  "cliente.exportar",
  "cliente.anonimizar",
  "consentimento.fidelidade",
  "consentimento.marketing",
  "retencao.executar",
  "retencao.travada",
  "privacidade.contato",
  "recebivel.cancelar",
  "pagavel.pagar",
  "pagavel.cancelar",
  "produto.preco",
  "produto.receita",
  "insumo.custo",
  "pagamento.forma",
  "fidelidade.config",
  "mesa.qr",
  "pedido_online.config",
  "cupom.salvar",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditEntity =
  | "usuario"
  | "rede"
  | "pedido"
  | "conta"
  | "caixa"
  | "cliente"
  | "sistema"
  | "configuracao"
  | "recebivel"
  | "pagavel"
  | "produto"
  | "insumo"
  | "forma_pagamento"
  | "fidelidade"
  | "mesa"
  | "cupom";

export interface AuditEntry {
  id: number;
  at: string;
  userId: number | null;
  /** Usuário e nome de quem fez, gravados no momento da ação (null = o próprio sistema). */
  username: string | null;
  userName: string | null;
  action: AuditAction;
  entity: AuditEntity;
  entityId: number | null;
  details: Record<string, unknown> | null;
}

export const auditFiltersSchema = z.object({
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  userId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export interface AuditPage {
  items: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
}

type Row = Record<string, any>;

/**
 * Trilha de auditoria: quem cancelou, deu desconto, abriu/fechou o caixa, mexeu em usuário
 * ou executou uma ação de LGPD, e quando. `record` é chamado dentro da mesma `transaction`
 * da ação (se a ação falhar, o registro some junto). `details` leva só ids, valores e
 * perfis: **nunca** nome, telefone, endereço ou IP de cliente.
 */
export class AuditService {
  constructor(private readonly db: Database) {}

  record(e: {
    userId: number | null | undefined;
    action: AuditAction;
    entity: AuditEntity;
    entityId?: number | null;
    details?: Record<string, unknown>;
    at?: string;
  }): void {
    let details = e.details && Object.keys(e.details).length ? JSON.stringify(e.details) : null;
    // Erro de programação (details grande demais): não perde a ação, só o detalhe.
    if (details && details.length > AUDIT_DETAILS_MAX) details = JSON.stringify({ truncated: true });
    // Guarda usuário e nome de quem fez no próprio registro: renomear ou desativar a conta
    // depois não muda o que a trilha mostra.
    const who = e.userId
      ? (this.db.prepare("SELECT username, name FROM users WHERE id = ?").get(e.userId) as Row | undefined)
      : undefined;
    this.db
      .prepare(
        `INSERT INTO audit_log (at, user_id, user_username, user_name, action, entity, entity_id, details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.at ?? nowIso(),
        e.userId ?? null,
        who?.username ?? null,
        who?.name ?? null,
        e.action,
        e.entity,
        e.entityId ?? null,
        details,
      );
  }

  /**
   * GET /audit (dono/gerente): mais recentes primeiro. `from`/`to` são datas no fuso do
   * restaurante (como nos relatórios): a consulta pega um dia de folga e o filtro fino é local.
   */
  list(input: z.input<typeof auditFiltersSchema> = {}): AuditPage {
    const f = auditFiltersSchema.parse(input);
    if (f.from && f.to && f.from > f.to) throw new AppError("A data inicial é depois da final");
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (f.from) {
      where.push("a.at >= ?");
      params.push(addDays(f.from, -1));
    }
    if (f.to) {
      where.push("a.at <= ?");
      params.push(addDays(f.to, 1) + "T99");
    }
    if (f.action) {
      where.push("a.action = ?");
      params.push(f.action);
    }
    if (f.userId) {
      where.push("a.user_id = ?");
      params.push(f.userId);
    }
    const rows = (
      this.db
        .prepare(
          `SELECT a.* FROM audit_log a
           ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY a.at DESC, a.id DESC`,
        )
        .all(...params) as Row[]
    ).filter((r) => {
      if (!f.from && !f.to) return true;
      const d = localParts(r.at).date;
      return (!f.from || d >= f.from) && (!f.to || d <= f.to);
    });
    const start = (f.page - 1) * f.pageSize;
    return { items: rows.slice(start, start + f.pageSize).map(toEntry), total: rows.length, page: f.page, pageSize: f.pageSize };
  }

  /** Registros de uma ação em ordem de gravação (id): hora e se foi forçada (`details.forced`). */
  runs(action: AuditAction): { id: number; at: string; forced: boolean }[] {
    return (this.db.prepare("SELECT id, at, details FROM audit_log WHERE action = ? ORDER BY id").all(action) as Row[]).map((r) => ({
      id: r.id,
      at: r.at,
      forced: !!(r.details && JSON.parse(r.details).forced),
    }));
  }

  /** Quantos registros a faxina apagaria com este corte, e o total da trilha (trava da retenção). */
  purgeStats(cutoffIso: string): { older: number; total: number } {
    const r = this.db
      .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN at < ? THEN 1 ELSE 0 END), 0) AS older FROM audit_log")
      .get(cutoffIso) as Row;
    return { older: Number(r.older), total: Number(r.total) };
  }

  /** Faxina da trilha: apaga o que é mais velho que `cutoffIso`. Devolve quantos saíram. */
  purgeOlderThan(cutoffIso: string): number {
    return Number(this.db.prepare("DELETE FROM audit_log WHERE at < ?").run(cutoffIso).changes);
  }
}

function toEntry(r: Row): AuditEntry {
  return {
    id: r.id,
    at: r.at,
    userId: r.user_id,
    username: r.user_username ?? null,
    userName: r.user_name ?? null,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    details: r.details ? JSON.parse(r.details) : null,
  };
}

/**
 * IP de uma rede liberada, para a trilha: IPv4 sem o último número ("192.168.0.x"); IPv6 já
 * chega agrupado por /64 (a rede, não o aparelho) e fica assim. Basta para a gestão
 * reconhecer "foi a rede do restaurante" sem guardar o endereço exato de ninguém.
 */
export function maskIp(ip: string): string {
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.x`;
  return ip;
}
