import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../../api/client";
import type { CashSession, PaymentMethod } from "../../api/types";
import { money } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { methodName } from "./finance";
import { Feedback, SummaryCards } from "./ui";

async function load() {
  const [sessions, methods] = await Promise.all([api<CashSession[]>("/cash/sessions"), api<PaymentMethod[]>("/payment-methods", { query: { includeInactive: true } })]);
  return { sessions, methods };
}

const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const MOVEMENT_LABEL: Record<string, string> = { venda: "Venda", recebimento: "Recebimento", sangria: "Sangria", suprimento: "Suprimento" };

/** Histórico de caixas (dono e gerente): abertura, vendas, esperado, contado e diferença. */
export function CashHistoryTab() {
  const { data, error } = usePolling(load, 60_000);
  const [openId, setOpenId] = useState<number | null>(null);

  const closed = data?.sessions.filter((s) => s.status === "fechado") ?? [];
  const last30 = closed.slice(0, 30);
  const diffTotal = last30.reduce((s, c) => s + (c.totals.differenceCents ?? 0), 0);
  const withDiff = last30.filter((c) => (c.totals.differenceCents ?? 0) !== 0).length;

  return (
    <>
      <Feedback done={null} error={error} />
      <SummaryCards
        items={
          data
            ? [
                {
                  label: "Caixa agora",
                  value: data.sessions.some((s) => s.status === "aberto") ? "Aberto" : "Fechado",
                  hint: data.sessions.find((s) => s.status === "aberto") ? `desde ${when(data.sessions.find((s) => s.status === "aberto")!.openedAt)}` : "abre na tela Caixa",
                },
                {
                  label: "Diferença nos fechamentos",
                  value: money(diffTotal),
                  hint:
                    last30.length === 0
                      ? "nenhum caixa fechado"
                      : `${last30.length === 1 ? "no último caixa" : `nos últimos ${last30.length} caixas`}: ${withDiff} com diferença`,
                  tone: diffTotal < 0 ? "danger" : diffTotal > 0 ? "warn" : "ok",
                },
              ]
            : []
        }
      />

      <section className="card list-card">
        {!data ? (
          <div className="skeleton skeleton--list" />
        ) : data.sessions.length === 0 ? (
          <p className="empty">Nenhum caixa aberto ainda.</p>
        ) : (
          <ul className="finance-list">
            {data.sessions.map((s) => {
              const diff = s.totals.differenceCents;
              const expanded = openId === s.id;
              return (
                <li key={s.id} className="cash-session">
                  <button type="button" className="finance-row cash-session__head" aria-expanded={expanded} onClick={() => setOpenId(expanded ? null : s.id)}>
                    <span className="finance-row__main">
                      <strong>
                        Caixa #{s.id} · {when(s.openedAt)}
                        {s.closedAt && ` → ${when(s.closedAt)}`}
                      </strong>
                      <small className="muted">
                        troco {money(s.openingCents)} · vendas {money(s.totals.salesCents)}
                        {(s.totals.receiptsCents ?? 0) > 0 && ` · recebimentos ${money(s.totals.receiptsCents!)}`}
                      </small>
                    </span>
                    <span className="finance-row__value">
                      {s.status === "aberto" ? (
                        <span className="chip chip--ok">aberto</span>
                      ) : (
                        <>
                          <strong>contado {money(s.totals.countedCents ?? 0)}</strong>
                          <span className={`chip ${diff === 0 ? "chip--ok" : diff! < 0 ? "chip--danger" : "chip--warn"}`}>
                            {diff === 0 ? "bateu" : diff! < 0 ? `faltou ${money(-diff!)}` : `sobrou ${money(diff!)}`}
                          </span>
                        </>
                      )}
                    </span>
                    <ChevronDown size={18} aria-hidden className="cash-session__chevron" />
                  </button>
                  {expanded && (
                    <div className="cash-session__body">
                      <dl className="totals">
                        <div>
                          <dt>Troco inicial</dt>
                          <dd>{money(s.openingCents)}</dd>
                        </div>
                        {Object.entries(s.totals.byPaymentMethod).map(([code, cents]) => (
                          <div key={code}>
                            <dt>{methodName(data.methods, code)}</dt>
                            <dd>{money(cents)}</dd>
                          </div>
                        ))}
                        <div>
                          <dt>Suprimentos</dt>
                          <dd>{money(s.totals.depositsCents ?? 0)}</dd>
                        </div>
                        <div>
                          <dt>Sangrias</dt>
                          <dd>− {money(s.totals.withdrawalsCents ?? 0)}</dd>
                        </div>
                        <div className="totals__total">
                          <dt>Dinheiro esperado na gaveta</dt>
                          <dd>{money(s.totals.expectedCashCents)}</dd>
                        </div>
                        {s.totals.countedCents !== null && (
                          <div>
                            <dt>Contado no fechamento</dt>
                            <dd>{money(s.totals.countedCents)}</dd>
                          </div>
                        )}
                      </dl>
                      {s.notes && <p className="muted small">Obs.: {s.notes}</p>}
                      {s.movements && s.movements.some((m) => m.type === "sangria" || m.type === "suprimento" || m.type === "recebimento") && (
                        <>
                          <h3 className="small">Sangrias, suprimentos e recebimentos</h3>
                          <ul className="stock-history">
                            {s.movements
                              .filter((m) => m.type !== "venda")
                              .map((m) => (
                                <li key={m.id}>
                                  <span>
                                    {MOVEMENT_LABEL[m.type]}
                                    <small className="muted">
                                      {" "}
                                      · {when(m.createdAt)}
                                      {m.paymentMethod && ` · ${methodName(data.methods, m.paymentMethod)}`}
                                      {m.description && ` · ${m.description}`}
                                    </small>
                                  </span>
                                  <strong className={m.type === "sangria" ? "text-danger" : ""}>
                                    {m.type === "sangria" ? "− " : ""}
                                    {money(m.amountCents)}
                                  </strong>
                                </li>
                              ))}
                          </ul>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
