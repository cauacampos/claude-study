import { money } from "../../lib/format";
import { BarList, ReportState, Stat } from "./charts";
import { useReport } from "./period";
import type { Range } from "./ReportsPage";

interface Losses {
  totalCents: number;
  registeredCents: number;
  discardedBatchesCents: number;
  inventoryDifferenceCents: number;
  byIngredient: { ingredientId: number; name: string; unit: string; quantity: number; costCents: number }[];
  byReason: { reason: string; costCents: number }[];
}

/** Perdas: saídas registradas, lotes descartados e diferenças de inventário, ao custo. */
export function LossesTab({ range }: { range: Range }) {
  const r = useReport<Losses>("/reports/losses", range);
  const d = r.data;
  return (
    <>
      <ReportState error={r.error} loading={!d && !r.error} onRetry={r.reload} />
      {d && (
        <>
          <div className="finance-summary">
            <Stat label="Total perdido" value={money(d.totalCents)} tone={d.totalCents > 0 ? "danger" : "ok"} />
            <Stat label="Saídas registradas" value={money(d.registeredCents)} hint="quebra, vencido, consumo interno..." />
            <Stat label="Lotes descartados" value={money(d.discardedBatchesCents)} hint="baixa de lote vencido" />
            <Stat label="Diferença de inventário" value={money(d.inventoryDifferenceCents)} hint="contagem menor que o sistema" />
          </div>
          {d.totalCents === 0 ? (
            <p className="card empty">Nenhuma perda registrada no período.</p>
          ) : (
            <div className="report-grid">
              <section className="card report-card">
                <h2>Por insumo</h2>
                <BarList
                  rows={d.byIngredient.map((i) => ({
                    key: i.ingredientId,
                    label: i.name,
                    value: i.costCents,
                    display: money(i.costCents),
                    hint: `${i.quantity.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} ${i.unit}`,
                    tone: "danger" as const,
                  }))}
                />
              </section>
              <section className="card report-card">
                <h2>Por motivo</h2>
                <BarList
                  rows={d.byReason.map((x) => ({ key: x.reason, label: x.reason, value: x.costCents, display: money(x.costCents), tone: "danger" as const }))}
                />
              </section>
            </div>
          )}
        </>
      )}
    </>
  );
}
