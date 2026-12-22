import type { ProductRanking } from "../../api/types";
import { money } from "../../lib/format";
import { BarList, ReportState, Stat } from "./charts";
import { pct, useReport } from "./period";
import type { Range } from "./ReportsPage";

interface Cmv {
  productRevenueCents: number;
  cmvCents: number;
  cmvPercent: number;
  grossMarginCents: number;
  byIngredient: { ingredientId: number; name: string; unit: string; quantity: number; costCents: number }[];
}

const ABC_HINT: Record<string, string> = {
  A: "os que somam 80% do faturamento",
  B: "até 95%",
  C: "o resto, incluindo quem não vendeu",
};

/** Curva ABC dos produtos e CMV real (custo dos lotes consumidos) do período. */
export function ProductsTab({ range }: { range: Range }) {
  const products = useReport<{ revenueCents: number; products: ProductRanking[] }>("/reports/products", range);
  const cmv = useReport<Cmv>("/reports/cmv", range);

  const list = products.data?.products ?? [];
  const sold = list.filter((p) => p.quantity > 0);
  const notSold = list.filter((p) => p.quantity === 0);
  const count = (c: string) => list.filter((p) => p.abcClass === c).length;

  return (
    <>
      <ReportState error={cmv.error} loading={!cmv.data && !cmv.error} onRetry={cmv.reload} />
      {cmv.data && (
        <div className="finance-summary">
          <Stat label="Faturamento de produtos" value={money(cmv.data.productRevenueCents)} hint="preço dos itens, sem 10% e taxa de entrega" />
          <Stat label="CMV (custo do que foi vendido)" value={money(cmv.data.cmvCents)} hint="ao custo dos lotes usados" />
          <Stat
            label="CMV %"
            value={cmv.data.productRevenueCents ? pct(cmv.data.cmvPercent) : "—"}
            hint="referência comum: 28% a 35%"
            tone={!cmv.data.productRevenueCents ? undefined : cmv.data.cmvPercent > 40 ? "danger" : cmv.data.cmvPercent > 35 ? "warn" : "ok"}
          />
          <Stat label="Margem bruta" value={money(cmv.data.grossMarginCents)} />
        </div>
      )}

      <ReportState error={products.error} loading={!products.data && !products.error && !!cmv.data} onRetry={products.reload} />
      {products.data && (
        <div className="report-grid report-grid--wide">
          <section className="card report-card">
            <h2>Curva ABC</h2>
            <p className="muted small">
              A ({count("A")}): {ABC_HINT.A}; B ({count("B")}): {ABC_HINT.B}; C ({count("C")}): {ABC_HINT.C}.
            </p>
            {sold.length === 0 ? (
              <p className="muted small">Nenhum produto vendido no período.</p>
            ) : (
              <div className="table-scroll">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Produto</th>
                      <th className="num">Qtd.</th>
                      <th className="num">Faturamento</th>
                      <th className="num">%</th>
                      <th className="num">Acum.</th>
                      <th>Curva</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sold.map((p) => (
                      <tr key={p.productId}>
                        <td>
                          {p.productName}
                          <small className="muted"> · {p.category}</small>
                        </td>
                        <td className="num">{p.quantity}</td>
                        <td className="num">{money(p.revenueCents)}</td>
                        <td className="num">{pct(p.sharePercent)}</td>
                        <td className="num">{pct(p.cumulativePercent)}</td>
                        <td>
                          <span className={`chip chip--abc-${p.abcClass}`}>{p.abcClass}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {notSold.length > 0 && (
              <p className="muted small">
                <strong>Não venderam ({notSold.length}):</strong> {notSold.map((p) => p.productName).join(", ")}.
              </p>
            )}
          </section>
          {cmv.data && (
            <section className="card report-card">
              <h2>Custo por insumo</h2>
              <BarList
                rows={cmv.data.byIngredient.slice(0, 12).map((i) => ({
                  key: i.ingredientId,
                  label: i.name,
                  value: i.costCents,
                  display: money(i.costCents),
                  hint: `${i.quantity.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} ${i.unit}`,
                }))}
                empty="Nenhum consumo de insumo no período."
              />
              {cmv.data.byIngredient.length > 12 && <p className="muted small">E mais {cmv.data.byIngredient.length - 12} insumos.</p>}
            </section>
          )}
        </div>
      )}
    </>
  );
}
