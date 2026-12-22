import { useState } from "react";
import { money } from "../../lib/format";
import { CATEGORY_LABEL, currentMonth, monthLabel } from "../finance/finance";
import { ReportState, Stat } from "./charts";
import { pct, useReport } from "./period";

interface Dre {
  grossRevenueCents: number;
  paymentFeesCents: number;
  netRevenueCents: number;
  cmvCents: number;
  lossesCents: number;
  grossProfitCents: number;
  expenses: { category: string; amountCents: number }[];
  expensesCents: number;
  resultCents: number;
  marginPercent: number;
}

/** DRE simplificado do mês: faturamento − taxas − CMV − perdas − despesas = resultado. */
export function DreTab() {
  const [month, setMonth] = useState(currentMonth());
  const r = useReport<Dre>("/reports/dre", month ? { month } : null);
  const d = r.data;
  const pctOf = (cents: number) => (d && d.grossRevenueCents ? pct((cents / d.grossRevenueCents) * 100) : "—");

  const line = (label: string, cents: number, opts: { minus?: boolean; strong?: boolean; sub?: boolean } = {}) => (
    <div className={`dre__line ${opts.strong ? "dre__line--total" : ""} ${opts.sub ? "dre__line--sub" : ""}`}>
      <dt>{label}</dt>
      <dd>
        <span className={opts.strong && cents < 0 ? "text-danger" : undefined}>
          {opts.minus && cents > 0 ? "− " : ""}
          {money(cents)}
        </span>
        <small className="muted">{pctOf(cents)}</small>
      </dd>
    </div>
  );

  return (
    <>
      <div className="report-period">
        <label className="field finance-month">
          <span>Mês</span>
          <input type="month" value={month} max={currentMonth()} onChange={(e) => setMonth(e.target.value)} />
        </label>
      </div>
      {month && <ReportState error={r.error} loading={!d && !r.error} onRetry={r.reload} />}
      {d && (
        <>
          <div className="finance-summary">
            <Stat label="Faturamento" value={money(d.grossRevenueCents)} />
            <Stat label="Lucro bruto" value={money(d.grossProfitCents)} hint="depois de taxas, CMV e perdas" />
            <Stat label="Despesas" value={money(d.expensesCents)} hint="contas a pagar que vencem no mês" />
            <Stat
              label={d.resultCents >= 0 ? "Lucro do mês" : "Prejuízo do mês"}
              value={money(d.resultCents)}
              hint={d.grossRevenueCents ? `margem ${pct(d.marginPercent)}` : "sem faturamento no mês"}
              tone={d.resultCents >= 0 ? "ok" : "danger"}
            />
          </div>
          <section className="card report-card">
            <h2>DRE de {monthLabel(month)}</h2>
            <dl className="dre">
              {line("Faturamento bruto", d.grossRevenueCents)}
              {line("Taxas das formas de pagamento", d.paymentFeesCents, { minus: true, sub: true })}
              {line("Faturamento líquido", d.netRevenueCents, { strong: true })}
              {line("CMV (custo dos insumos consumidos)", d.cmvCents, { minus: true, sub: true })}
              {line("Perdas de estoque", d.lossesCents, { minus: true, sub: true })}
              {line("Lucro bruto", d.grossProfitCents, { strong: true })}
              {d.expenses.map((e) => (
                <div key={e.category}>{line(CATEGORY_LABEL[e.category as keyof typeof CATEGORY_LABEL] ?? e.category, e.amountCents, { minus: true, sub: true })}</div>
              ))}
              {d.expenses.length === 0 && line("Despesas", 0, { sub: true })}
              {line("Resultado", d.resultCents, { strong: true })}
            </dl>
            <p className="muted small">
              Compras de fornecedor não entram como despesa: viram estoque e aparecem no CMV quando consumidas. Despesas contam pelo
              vencimento, pagas ou não. % sobre o faturamento bruto.
            </p>
          </section>
        </>
      )}
    </>
  );
}
