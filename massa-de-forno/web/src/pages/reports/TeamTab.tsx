import { money, ROLE_LABEL } from "../../lib/format";
import { sectorLabel } from "../kitchen/tickets";
import { BarList, ReportState } from "./charts";
import { minutes, useReport } from "./period";
import type { Range } from "./ReportsPage";

interface Waiters {
  waiters: { userId: number | null; name: string; role: string | null; sales: number; revenueCents: number; averageTicketCents: number; serviceFeeCents: number; itemsSold: number }[];
}

/** Tempos em minutos; null quando os itens não têm os horários registrados. */
interface PrepRow {
  items: number;
  avgQueueMinutes: number | null;
  avgPrepMinutes: number | null;
  avgTotalMinutes: number | null;
  maxTotalMinutes: number | null;
}

interface PrepTimes {
  bySector: (PrepRow & { sector: string })[];
  byProduct: (PrepRow & { productId: number; productName: string; sector: string })[];
}

/** Vendas por atendente e tempos de preparo da cozinha. */
export function TeamTab({ range }: { range: Range }) {
  const waiters = useReport<Waiters>("/reports/waiters", range);
  const prep = useReport<PrepTimes>("/reports/prep-times", range);

  return (
    <>
      <ReportState error={waiters.error} loading={!waiters.data && !waiters.error} onRetry={waiters.reload} />
      {waiters.data && (
        <section className="card report-card">
          <h2>Por atendente</h2>
          <p className="muted small">Quem abriu a conta da mesa ou lançou o pedido. Os 10% são os da taxa de serviço gerada.</p>
          {waiters.data.waiters.length === 0 ? (
            <p className="muted small">Nenhuma venda no período.</p>
          ) : (
            <div className="table-scroll">
              <table className="report-table">
                <thead>
                  <tr>
                    <th>Atendente</th>
                    <th className="num">Vendas</th>
                    <th className="num">Faturamento</th>
                    <th className="num">Ticket médio</th>
                    <th className="num">10% gerados</th>
                    <th className="num">Itens</th>
                  </tr>
                </thead>
                <tbody>
                  {waiters.data.waiters.map((w) => (
                    <tr key={w.userId ?? "sem"}>
                      <td>
                        {w.name}
                        {w.role && <small className="muted"> · {ROLE_LABEL[w.role] ?? w.role}</small>}
                      </td>
                      <td className="num">{w.sales}</td>
                      <td className="num">{money(w.revenueCents)}</td>
                      <td className="num">{money(w.averageTicketCents)}</td>
                      <td className="num">{money(w.serviceFeeCents)}</td>
                      <td className="num">{w.itemsSold}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <ReportState error={prep.error} loading={!prep.data && !prep.error && !!waiters.data} onRetry={prep.reload} />
      {prep.data && (
        <div className="report-grid">
          <section className="card report-card">
            <h2>Tempo de preparo por setor</h2>
            <p className="muted small">Da entrada na fila até ficar pronto (média). Fila = esperando começar.</p>
            {prep.data.bySector.length === 0 ? (
              <p className="muted small">Nenhum item preparado no período.</p>
            ) : (
              <div className="table-scroll">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Setor</th>
                      <th className="num">Itens</th>
                      <th className="num">Fila</th>
                      <th className="num">Preparo</th>
                      <th className="num">Total</th>
                      <th className="num">Pior</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prep.data.bySector.map((s) => (
                      <tr key={s.sector}>
                        <td>{sectorLabel(s.sector)}</td>
                        <td className="num">{s.items}</td>
                        <td className="num">{minutes(s.avgQueueMinutes)}</td>
                        <td className="num">{minutes(s.avgPrepMinutes)}</td>
                        <td className="num">
                          <strong>{minutes(s.avgTotalMinutes)}</strong>
                        </td>
                        <td className="num">{minutes(s.maxTotalMinutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="card report-card">
            <h2>Pratos mais demorados</h2>
            <BarList
              rows={prep.data.byProduct
                .filter((p): p is typeof p & { avgTotalMinutes: number } => p.avgTotalMinutes !== null)
                .sort((a, b) => b.avgTotalMinutes - a.avgTotalMinutes)
                .slice(0, 10)
                .map((p) => ({
                  key: p.productId,
                  label: p.productName,
                  value: p.avgTotalMinutes,
                  display: minutes(p.avgTotalMinutes),
                  hint: `${p.items} itens · pior ${minutes(p.maxTotalMinutes)}`,
                }))}
              empty="Nenhum item com tempo registrado."
            />
          </section>
        </div>
      )}
    </>
  );
}
