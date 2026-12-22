import { useState } from "react";
import { brDate, centsInput, money, parseCents } from "../../lib/format";
import { ReportState, Stat } from "./charts";
import { useReport } from "./period";

interface CashFlow {
  from: string;
  to: string;
  openingBalanceCents: number;
  overdueReceivablesCents: number;
  overduePayablesCents: number;
  totalInflowCents: number;
  totalOutflowCents: number;
  closingBalanceCents: number;
  lowestBalance: { date: string; balanceCents: number };
  days: { date: string; inflowCents: number; outflowCents: number; balanceCents: number }[];
}

const WEEKDAY = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const weekday = (iso: string) => WEEKDAY[new Date(`${iso}T12:00:00`).getDay()];

/** Fluxo de caixa projetado: a receber (líquido) − a pagar, dia a dia, a partir do saldo de hoje. */
export function CashFlowTab() {
  const [days, setDays] = useState(30);
  const [balanceText, setBalanceText] = useState(() => sessionStorage.getItem("mdf.relatorios.saldo") ?? "");
  const unsigned = balanceText.trim().replace(/^-\s*/, "");
  // Vazio ou só "-" (começando a digitar um saldo negativo) contam como 0.
  const opening = unsigned ? parseCents(unsigned) : 0;
  const negative = balanceText.trim().startsWith("-");
  const invalid = opening === null;
  const openingCents = (opening ?? 0) * (negative ? -1 : 1);
  const r = useReport<CashFlow>("/reports/cash-flow", invalid ? null : { days, openingBalanceCents: openingCents });
  const d = r.data;
  const [onlyMoves, setOnlyMoves] = useState(true);
  const rows = d ? d.days.filter((x) => !onlyMoves || x.inflowCents || x.outflowCents) : [];
  const max = Math.max(1, ...(d?.days.map((x) => Math.abs(x.balanceCents)) ?? []));

  return (
    <>
      <div className="report-period report-period--form">
        <label className="field">
          <span>Saldo de hoje (conta + caixa)</span>
          <input
            inputMode="decimal"
            placeholder="0,00"
            value={balanceText}
            aria-invalid={invalid}
            onChange={(e) => {
              setBalanceText(e.target.value);
              sessionStorage.setItem("mdf.relatorios.saldo", e.target.value);
            }}
            onBlur={() => !invalid && opening && setBalanceText(`${negative ? "-" : ""}${centsInput(opening)}`)}
          />
        </label>
        <div className="chips-scroll" role="group" aria-label="Projetar">
          {[7, 15, 30, 60, 90].map((n) => (
            <button key={n} type="button" className="cat-tab" aria-pressed={days === n} onClick={() => setDays(n)}>
              {n} dias
            </button>
          ))}
        </div>
      </div>
      {invalid && (
        <p className="alert" role="alert">
          Saldo inválido. Use algo como 1.500,00.
        </p>
      )}
      {!invalid && <ReportState error={r.error} loading={!d && !r.error} onRetry={r.reload} />}
      {d && (
        <>
          <div className="finance-summary">
            <Stat label="Entra (a receber)" value={money(d.totalInflowCents)} hint="líquido das taxas" />
            <Stat
              label="Sai (a pagar)"
              value={money(d.totalOutflowCents)}
              hint={d.overduePayablesCents ? `inclui ${money(d.overduePayablesCents)} já vencidos` : "nada vencido"}
              tone={d.overduePayablesCents ? "warn" : undefined}
            />
            <Stat
              label="Dia mais apertado"
              value={money(d.lowestBalance.balanceCents)}
              hint={`${weekday(d.lowestBalance.date)}, ${brDate(d.lowestBalance.date)}`}
              tone={d.lowestBalance.balanceCents < 0 ? "danger" : "ok"}
            />
            <Stat label={`Saldo em ${brDate(d.to)}`} value={money(d.closingBalanceCents)} tone={d.closingBalanceCents < 0 ? "danger" : undefined} />
          </div>
          {d.lowestBalance.balanceCents < 0 && (
            <p className="alert" role="alert">
              O saldo fica negativo em {brDate(d.lowestBalance.date)}. Antecipe recebíveis, negocie prazos ou adie compras.
            </p>
          )}
          <section className="card report-card">
            <div className="report-card__head">
              <h2>Dia a dia</h2>
              <label className="check">
                <input type="checkbox" checked={onlyMoves} onChange={(e) => setOnlyMoves(e.target.checked)} /> Só dias com movimento
              </label>
            </div>
            <p className="muted small">Vencidos entram no primeiro dia. O saldo é o acumulado depois do dia.</p>
            {rows.length === 0 ? (
              <p className="muted small">Nada entra nem sai nesse período.</p>
            ) : (
              <div className="table-scroll">
                <table className="report-table cash-flow">
                  <thead>
                    <tr>
                      <th>Dia</th>
                      <th className="num">Entra</th>
                      <th className="num">Sai</th>
                      <th className="num">Saldo</th>
                      <th className="cash-flow__bar-col" aria-hidden />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((x) => (
                      <tr key={x.date}>
                        <td>
                          {brDate(x.date).slice(0, 5)} <small className="muted">{weekday(x.date)}</small>
                        </td>
                        <td className="num">{x.inflowCents ? money(x.inflowCents) : "—"}</td>
                        <td className="num">{x.outflowCents ? `− ${money(x.outflowCents)}` : "—"}</td>
                        <td className={`num ${x.balanceCents < 0 ? "text-danger" : ""}`}>
                          <strong>{money(x.balanceCents)}</strong>
                        </td>
                        <td className="cash-flow__bar-col" aria-hidden>
                          <span
                            className={`cash-flow__bar ${x.balanceCents < 0 ? "cash-flow__bar--neg" : ""}`}
                            style={{ width: `${(Math.abs(x.balanceCents) / max) * 100}%` }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
