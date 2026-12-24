import { api } from "../../api/client";
import type { PaymentMethod } from "../../api/types";
import { money } from "../../lib/format";
import { methodName } from "../finance/finance";
import { BarList, Columns, ReportState, Stat } from "./charts";
import { CHANNEL_LABEL, num, shortMoney, type Range, useReport } from "./period";
import { useEffect, useState } from "react";

interface SummaryReport {
  sales: {
    closedSales: number;
    canceledOrders: number;
    revenueCents: number;
    feesCents: number;
    netRevenueCents: number;
    averageTicketCents: number;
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

interface ByTime {
  byHour: { hour: number; sales: number; revenueCents: number }[];
  byWeekday: { weekday: number; name: string; days: number; sales: number; revenueCents: number; averageRevenuePerDayCents: number }[];
}

/** Vendas do período: faturamento, ticket, canais, formas de pagamento, horários e dias da semana. */
export function OverviewTab({ range }: { range: Range }) {
  const summary = useReport<SummaryReport>("/reports/summary", range);
  const time = useReport<ByTime>("/reports/sales-by-time", range);
  const [methods, setMethods] = useState<PaymentMethod[]>();
  useEffect(() => {
    api<PaymentMethod[]>("/payment-methods", { query: { includeInactive: true } }).then(setMethods, () => setMethods([]));
  }, []);

  const s = summary.data?.sales;
  const f = summary.data?.finance;
  // Mostra o expediente (11h–23h), estendido se houve venda fora dele.
  const active = time.data?.byHour.filter((h) => h.sales > 0) ?? [];
  const firstHour = Math.min(11, active[0]?.hour ?? 11);
  const lastHour = Math.max(23, active[active.length - 1]?.hour ?? 23);
  const hours = time.data?.byHour.filter((h) => h.hour >= firstHour && h.hour <= lastHour) ?? [];

  return (
    <>
      <ReportState error={summary.error} loading={!summary.data && !summary.error} onRetry={summary.reload} />
      {s && f && (
        <>
          <div className="finance-summary">
            <Stat label="Faturamento" value={money(s.revenueCents)} hint={`líquido ${money(s.netRevenueCents)} (taxas ${money(s.feesCents)})${s.tipsCents ? ` · gorjetas à parte ${money(s.tipsCents)}` : ""}`} />
            <Stat label="Vendas" value={num(s.closedSales)} hint={s.canceledOrders ? `${num(s.canceledOrders)} pedidos cancelados` : "nenhum cancelado"} />
            <Stat label="Ticket médio" value={money(s.averageTicketCents)} hint="por conta de mesa ou pedido" />
            <Stat
              label="Contas vencidas"
              value={money(f.payablesOverdueCents)}
              hint={`a receber vencido ${money(f.receivablesOverdueCents)}`}
              tone={f.payablesOverdueCents > 0 ? "danger" : "ok"}
            />
          </div>

          <div className="report-grid">
            <section className="card report-card">
              <h2>Por canal</h2>
              <BarList
                rows={Object.entries(s.byChannel)
                  .sort((a, b) => b[1].revenueCents - a[1].revenueCents)
                  .map(([ch, v]) => ({
                    key: ch,
                    label: CHANNEL_LABEL[ch] ?? ch,
                    value: v.revenueCents,
                    display: money(v.revenueCents),
                    hint: `${num(v.sales)} ${v.sales === 1 ? "venda" : "vendas"}`,
                  }))}
                empty="Nenhuma venda no período."
              />
            </section>
            <section className="card report-card">
              <h2>Por forma de pagamento</h2>
              <BarList
                rows={Object.entries(s.byPaymentMethod)
                  .sort((a, b) => b[1] - a[1])
                  .map(([code, cents]) => ({ key: code, label: methodName(methods, code), value: cents, display: money(cents) }))}
                empty="Nenhum pagamento no período."
              />
              {s.tipsCents > 0 && (
                <p className="muted small">Inclui {money(s.tipsCents)} de gorjetas (o que entrou no caixa = faturamento + gorjetas).</p>
              )}
            </section>
          </div>
        </>
      )}

      <ReportState error={time.error} loading={!time.data && !time.error && !!summary.data} onRetry={time.reload} />
      {time.data && (
        <div className="report-grid">
          <section className="card report-card">
            <h2>Vendas por hora</h2>
            {active.length === 0 ? (
              <p className="muted small">Nenhuma venda no período.</p>
            ) : (
              <Columns
                label="Faturamento por hora do dia"
                cols={hours.map((h) => ({
                  key: h.hour,
                  label: `${h.hour}h`,
                  value: h.revenueCents,
                  short: shortMoney(h.revenueCents),
                  hint: `${h.hour}h: ${num(h.sales)} ${h.sales === 1 ? "venda" : "vendas"}, ${money(h.revenueCents)}`,
                }))}
              />
            )}
            {active.length > 0 && (
              <details className="report-details">
                <summary>Ver valores por hora</summary>
                <table className="report-table">
                  <tbody>
                    {active.map((h) => (
                      <tr key={h.hour}>
                        <td>{h.hour}h</td>
                        <td className="num">
                          {num(h.sales)} {h.sales === 1 ? "venda" : "vendas"}
                        </td>
                        <td className="num">{money(h.revenueCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
            {active.length > 0 && (
              <p className="muted small">
                Pico: {(() => {
                  const top = [...active].sort((a, b) => b.revenueCents - a.revenueCents)[0]!;
                  return `${top.hour}h (${money(top.revenueCents)}, ${num(top.sales)} ${top.sales === 1 ? "venda" : "vendas"})`;
                })()}
              </p>
            )}
          </section>
          <section className="card report-card">
            <h2>Média por dia da semana</h2>
            <BarList
              rows={time.data.byWeekday.map((d) => ({
                key: d.weekday,
                label: d.name.charAt(0).toUpperCase() + d.name.slice(1),
                value: d.averageRevenuePerDayCents,
                display: money(d.averageRevenuePerDayCents),
                hint: `${num(d.sales)} vendas em ${num(d.days)} ${d.days === 1 ? "dia" : "dias"} (total ${money(d.revenueCents)})`,
              }))}
              empty="Nenhuma venda no período."
            />
          </section>
        </div>
      )}

      {summary.data && summary.data.lowStock.length > 0 && (
        <section className="card report-card">
          <h2>Estoque abaixo do mínimo agora</h2>
          <ul className="stock-history">
            {summary.data.lowStock.map((i) => (
              <li key={i.id}>
                <span>{i.name}</span>
                <strong className="text-danger">
                  {i.stockQuantity.toLocaleString("pt-BR")} {i.unit} <small className="muted">/ mín. {i.minStock.toLocaleString("pt-BR")}</small>
                </strong>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
