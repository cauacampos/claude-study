import type { ReactNode } from "react";

/**
 * Barras horizontais de uma série (magnitude): uma cor só, valor escrito ao lado
 * (a cor nunca é a única pista) e o detalhe no título ao passar o mouse.
 */
export function BarList({
  rows,
  empty = "Nada no período.",
}: {
  rows: { key: string | number; label: ReactNode; value: number; display: string; hint?: string; tone?: "danger" }[];
  empty?: string;
}) {
  const max = Math.max(0, ...rows.map((r) => Math.abs(r.value)));
  if (rows.length === 0 || max === 0) return <p className="muted small">{empty}</p>;
  return (
    <ul className="bar-list">
      {rows.map((r) => (
        <li key={r.key}>
          <span className="bar-list__label">
            {r.label}
            {r.hint && <small className="muted">{r.hint}</small>}
          </span>
          <span className="bar-list__track" aria-hidden>
            <span className={`bar-list__fill ${r.tone ? `bar-list__fill--${r.tone}` : ""}`} style={{ width: r.value ? `max(3px, ${(Math.abs(r.value) / max) * 100}%)` : 0 }} />
          </span>
          <span className="bar-list__value">{r.display}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Colunas verticais (ex.: vendas por hora). Cada coluna com valor tem o valor curto escrito em
 * cima (sem depender de hover); com muitas colunas os valores não cabem, e fica só o do pico. O
 * detalhe completo fica no título e na tabela de quem usa.
 */
export function Columns({
  cols,
  label,
}: {
  cols: { key: string | number; label: string; value: number; short: string; hint: string }[];
  label: string;
}) {
  const max = Math.max(0, ...cols.map((c) => c.value));
  const peak = cols.find((c) => c.value === max);
  const crowded = cols.length > 13; // o dia comum vai das 11h às 23h: 13 colunas
  return (
    <div className={`columns ${crowded ? "columns--crowded" : ""}`} role="group" aria-label={label}>
      {cols.map((c) => (
        <div key={c.key} className="columns__col" title={c.hint} role="img" aria-label={c.hint}>
          {c.value > 0 && (!crowded || c === peak) && (
            <span className="columns__value" aria-hidden>
              {c.short}
            </span>
          )}
          <span className="columns__bar" style={{ height: max ? `${Math.max(c.value > 0 ? 3 : 0, (c.value / max) * 75)}%` : 0 }} />
          <span className="columns__label">{c.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "danger" | "ok" | "warn" }) {
  return (
    <div className={`card finance-summary__card ${tone ? `finance-summary__card--${tone}` : ""}`}>
      <span className="muted small">{label}</span>
      <strong>{value}</strong>
      {hint && <small className="muted">{hint}</small>}
    </div>
  );
}

export function ReportState({ error, loading, onRetry }: { error: string | null; loading: boolean; onRetry: () => void }) {
  if (error)
    return (
      <p className="alert alert--row" role="alert">
        <span>{error}</span>
        <button type="button" className="btn btn--small" onClick={onRetry}>
          Tentar de novo
        </button>
      </p>
    );
  if (loading) return <div className="card skeleton skeleton--list" />;
  return null;
}
