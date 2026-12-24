import { useState } from "react";
import { BarChart3, CalendarRange, LineChart, PieChart, Trash2, Users } from "lucide-react";
import { addDays, isoDate } from "../../lib/format";
import { PRESETS, presetRange, restaurantNow, useReport, type Preset, type Range } from "./period";
import { OverviewTab } from "./OverviewTab";
import { ProductsTab } from "./ProductsTab";
import { TeamTab } from "./TeamTab";
import { LossesTab } from "./LossesTab";
import { DreTab } from "./DreTab";
import { CashFlowTab } from "./CashFlowTab";

type Tab = "geral" | "produtos" | "equipe" | "perdas" | "dre" | "fluxo";

const TABS: { value: Tab; label: string; icon: typeof BarChart3; period: boolean }[] = [
  { value: "geral", label: "Vendas", icon: BarChart3, period: true },
  { value: "produtos", label: "Produtos e CMV", icon: PieChart, period: true },
  { value: "equipe", label: "Equipe e cozinha", icon: Users, period: true },
  { value: "perdas", label: "Perdas", icon: Trash2, period: true },
  { value: "dre", label: "DRE do mês", icon: CalendarRange, period: false },
  { value: "fluxo", label: "Fluxo de caixa", icon: LineChart, period: false },
];

/** Relatórios (dono e gerente): vendas, produtos/CMV, equipe, perdas, DRE e fluxo de caixa. */
export function ReportsPage() {
  const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem("mdf.relatorios.aba") as Tab | null) ?? "geral");
  const [preset, setPreset] = useState<Preset>("mes");
  const [custom, setCustom] = useState(() => presetRange("mes"));
  const current = TABS.find((t) => t.value === tab) ?? TABS[0]!;
  const range: Range = preset === "outro" ? custom : preset === "tudo" ? { all: "true" } : presetRange(preset);
  // Todo o período: a API diz desde quando há registro.
  const whole = useReport<{ from: string; to: string }>("/reports/period", preset === "tudo" && current.period ? { all: "true" } : null);
  // Mesmo limite da API (um ano), para não mostrar um erro por relatório.
  const problem =
    preset !== "outro"
      ? null
      : !custom.from || !custom.to
        ? "Informe as duas datas."
        : custom.from > custom.to
          ? "A data inicial precisa ser antes da final."
          : custom.to > isoDate(addDays(new Date(`${custom.from}T12:00:00`), 366))
            ? "Escolha no máximo um ano."
            : null;
  const invalid = problem !== null;

  const choose = (t: Tab) => {
    setTab(t);
    sessionStorage.setItem("mdf.relatorios.aba", t);
  };

  return (
    <div className="page reports-page">
      <header className="page__head">
        <h1>
          <BarChart3 size={24} aria-hidden /> Relatórios
        </h1>
      </header>
      <div className="chips-scroll finance-tabs" role="group" aria-label="Relatório">
        {TABS.map(({ value, label, icon: Icon }) => (
          <button key={value} type="button" className="cat-tab" aria-pressed={tab === value} onClick={() => choose(value)}>
            <Icon size={16} aria-hidden /> {label}
          </button>
        ))}
      </div>

      {current.period && (
        <div className="report-period">
          <div className="chips-scroll" role="group" aria-label="Período">
            {PRESETS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="cat-tab"
                aria-pressed={preset === value}
                onClick={() => {
                  if (value === "outro" && "from" in range) setCustom(range);
                  setPreset(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {preset === "outro" && (
            <div className="report-period__dates">
              <label className="field">
                <span>De</span>
                <input type="date" value={custom.from} max={isoDate(restaurantNow())} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
              </label>
              <label className="field">
                <span>Até</span>
                <input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
              </label>
            </div>
          )}
          {whole.data && (
            <p className="muted small report-period__note">
              Do primeiro registro até hoje: {brDate(whole.data.from)} a {brDate(whole.data.to)}.
            </p>
          )}
          {problem && (
            <p className="alert" role="alert">
              {problem}
            </p>
          )}
        </div>
      )}

      {tab === "geral" && !invalid && <OverviewTab range={range} />}
      {tab === "produtos" && !invalid && <ProductsTab range={range} />}
      {tab === "equipe" && !invalid && <TeamTab range={range} />}
      {tab === "perdas" && !invalid && <LossesTab range={range} />}
      {tab === "dre" && <DreTab />}
      {tab === "fluxo" && <CashFlowTab />}
    </div>
  );
}

/** "2026-12-24" → "24/12/2026". */
function brDate(ymd: string) {
  return ymd.split("-").reverse().join("/");
}
