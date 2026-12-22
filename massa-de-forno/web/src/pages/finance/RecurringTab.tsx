import { useState } from "react";
import { CalendarPlus, Pencil, Plus } from "lucide-react";
import { api } from "../../api/client";
import { PAYABLE_CATEGORIES, type Payable, type PayableCategory, type RecurringPayable, type Supplier } from "../../api/types";
import { Modal } from "../../components/Modal";
import { centsInput, money, parseCents } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { CATEGORY_LABEL, currentMonth, monthLabel } from "./finance";
import { Feedback, SummaryCards, useSubmit } from "./ui";

async function load() {
  const [recurring, suppliers, monthPayables] = await Promise.all([
    api<RecurringPayable[]>("/recurring-payables", { query: { includeInactive: true } }),
    api<Supplier[]>("/suppliers"),
    // Todas as contas: o vencimento pode ter sido editado para fora do mês, então a conta
    // do mês é achada pelo mês de referência, não pela data.
    api<Payable[]>("/payables"),
  ]);
  return { recurring, suppliers, monthPayables };
}

/** Contas fixas (aluguel, energia, folha...): modelos que geram as contas a pagar de cada mês. */
export function RecurringTab() {
  const { data, error, refresh } = usePolling(load, 60_000);
  const [done, setDone] = useState<string | null>(null);
  const [editing, setEditing] = useState<RecurringPayable | "nova" | null>(null);
  const [generating, setGenerating] = useState(false);

  const active = data?.recurring.filter((r) => r.active) ?? [];
  const now = currentMonth();
  const inMonth = (r: RecurringPayable, ym: string) => r.active && r.startMonth <= ym && (!r.endMonth || r.endMonth >= ym);
  const thisMonth = active.filter((r) => inMonth(r, now));
  const generated = new Set(data?.monthPayables.filter((p) => p.referenceMonth === now).map((p) => p.recurringId));
  const notGenerated = thisMonth.filter((r) => !generated.has(r.id));

  const finish = async (message: string) => {
    setEditing(null);
    setGenerating(false);
    setDone(message);
    await refresh();
  };

  return (
    <>
      <Feedback done={done} error={error} />
      <SummaryCards
        items={
          data
            ? [
                { label: `Total fixo de ${monthLabel(now)}`, value: money(thisMonth.reduce((s, r) => s + r.amountCents, 0)), hint: `${thisMonth.length} ${thisMonth.length === 1 ? "conta" : "contas"}` },
                {
                  label: "Ainda não geradas este mês",
                  value: String(notGenerated.length),
                  hint: notGenerated.length ? notGenerated.map((r) => r.description).join(", ") : "tudo em dia",
                  tone: notGenerated.length ? "warn" : "ok",
                },
              ]
            : []
        }
      />

      <div className="finance-filters">
        <p className="muted small finance-filters__text">
          Cada modelo gera no máximo uma conta a pagar por mês: pode gerar de novo sem duplicar. Reajuste vale para os próximos meses.
        </p>
        <button type="button" className="btn btn--small btn--primary" onClick={() => setGenerating(true)} disabled={!data || active.length === 0}>
          <CalendarPlus size={16} aria-hidden /> Gerar contas do mês
        </button>
        <button type="button" className="btn btn--small" onClick={() => setEditing("nova")}>
          <Plus size={16} aria-hidden /> Nova conta fixa
        </button>
      </div>

      <section className="card list-card">
        {!data ? (
          <div className="skeleton skeleton--list" />
        ) : data.recurring.length === 0 ? (
          <p className="empty">Nenhuma conta fixa. Cadastre aluguel, energia, salários... e gere as contas de cada mês com um toque.</p>
        ) : (
          <ul className="finance-list">
            {data.recurring.map((r) => (
              <li key={r.id} className={`finance-row ${r.active ? "" : "finance-row--off"}`}>
                <div className="finance-row__main">
                  <strong>{r.description}</strong>
                  <small className="muted">
                    {CATEGORY_LABEL[r.category]}
                    {r.supplierId && ` · ${data.suppliers.find((s) => s.id === r.supplierId)?.name ?? "fornecedor"}`} · todo dia {r.dayOfMonth} ·
                    desde {monthLabel(r.startMonth)}
                    {r.endMonth && ` até ${monthLabel(r.endMonth)}`}
                    {r.lastGeneratedMonth && ` · gerada até ${monthLabel(r.lastGeneratedMonth)}`}
                    {r.notes && ` · ${r.notes}`}
                  </small>
                </div>
                <div className="finance-row__value">
                  <strong>{money(r.amountCents)}</strong>
                  {!r.active ? (
                    <span className="chip">desativada</span>
                  ) : r.endMonth && r.endMonth < now ? (
                    <span className="chip">encerrada</span>
                  ) : null}
                </div>
                <div className="finance-row__actions">
                  <button type="button" className="icon-btn icon-btn--ghost" aria-label={`Editar ${r.description}`} onClick={() => setEditing(r)}>
                    <Pencil size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing && data && (
        <RecurringModal
          recurring={editing === "nova" ? null : editing}
          suppliers={data.suppliers}
          onClose={() => setEditing(null)}
          onDone={(d, created) => finish(created ? `Conta fixa "${d}" cadastrada.` : `Conta fixa "${d}" atualizada.`)}
        />
      )}
      {generating && <GenerateModal onClose={() => setGenerating(false)} onDone={finish} />}
    </>
  );
}

function GenerateModal({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => Promise<void> }) {
  const [month, setMonth] = useState(currentMonth());
  const [months, setMonths] = useState(1);
  const { busy, error, setError, submit } = useSubmit();
  return (
    <Modal title="Gerar contas a pagar" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!month) return setError("Escolha o mês.");
          void submit(async () => {
            const created = await api<Payable[]>("/recurring-payables/generate", { method: "POST", body: { month, months } });
            const total = created.reduce((s, p) => s + p.amountCents, 0);
            await onDone(
              created.length === 0
                ? "Nenhuma conta nova: as desses meses já tinham sido geradas."
                : `${created.length} ${created.length === 1 ? "conta gerada" : "contas geradas"} (${money(total)}). Estão em "A pagar".`,
            );
          });
        }}
      >
        <div className="field-row">
          <label className="field">
            <span>A partir de</span>
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </label>
          <label className="field">
            <span>Quantos meses</span>
            <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">O que já foi gerado não se repete. Dia 31 em mês mais curto vence no último dia do mês.</p>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Gerando…" : "Gerar"}
        </button>
      </form>
    </Modal>
  );
}

function RecurringModal({
  recurring: r,
  suppliers,
  onClose,
  onDone,
}: {
  recurring: RecurringPayable | null;
  suppliers: Supplier[];
  onClose: () => void;
  onDone: (description: string, created: boolean) => Promise<void>;
}) {
  const [description, setDescription] = useState(r?.description ?? "");
  const [category, setCategory] = useState<PayableCategory>(r?.category ?? "aluguel");
  const [supplierId, setSupplierId] = useState(r?.supplierId ? String(r.supplierId) : "");
  const [amount, setAmount] = useState(r ? centsInput(r.amountCents) : "");
  const [day, setDay] = useState(String(r?.dayOfMonth ?? 10));
  const [startMonth, setStartMonth] = useState(r?.startMonth ?? currentMonth());
  const [endMonth, setEndMonth] = useState(r?.endMonth ?? "");
  const [notes, setNotes] = useState(r?.notes ?? "");
  const [active, setActive] = useState(r?.active ?? true);
  const { busy, error, setError, submit } = useSubmit();

  return (
    <Modal title={r ? `Editar ${r.description}` : "Nova conta fixa"} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const cents = parseCents(amount);
          const d = Number(day);
          if (!description.trim()) return setError("Informe a descrição.");
          if (!cents) return setError("Informe o valor.");
          if (!Number.isInteger(d) || d < 1 || d > 31) return setError("Dia do vencimento entre 1 e 31.");
          const start = r?.startMonth ?? startMonth;
          if (endMonth && endMonth < start) return setError("O último mês não pode ser antes do primeiro.");
          const common = {
            description: description.trim(),
            category,
            amountCents: cents,
            dayOfMonth: d,
            notes: notes.trim(),
          };
          void submit(async () => {
            if (r) {
              await api(`/recurring-payables/${r.id}`, {
                method: "PATCH",
                body: { ...common, supplierId: supplierId ? Number(supplierId) : null, endMonth: endMonth || null, active },
              });
            } else {
              await api("/recurring-payables", {
                method: "POST",
                body: { ...common, supplierId: supplierId ? Number(supplierId) : undefined, startMonth, endMonth: endMonth || undefined },
              });
            }
            await onDone(description.trim(), !r);
          });
        }}
      >
        <label className="field">
          <span>Descrição</span>
          <input value={description} maxLength={120} onChange={(e) => setDescription(e.target.value)} placeholder="ex.: Aluguel do salão" />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Valor (R$)</span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" />
          </label>
          <label className="field">
            <span>Dia do vencimento</span>
            <input inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value.replace(/\D/g, "").slice(0, 2))} />
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span>Categoria</span>
            <select value={category} onChange={(e) => setCategory(e.target.value as PayableCategory)}>
              {PAYABLE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Fornecedor (opcional)</span>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Nenhum</option>
              {suppliers
                .filter((s) => s.active || String(s.id) === supplierId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span>Primeiro mês</span>
            <input type="month" value={startMonth} disabled={r !== null} onChange={(e) => setStartMonth(e.target.value)} />
          </label>
          <label className="field">
            <span>Último mês (opcional)</span>
            <input type="month" value={endMonth} onChange={(e) => setEndMonth(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>Observação (opcional)</span>
          <input value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {r && (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>Ativa (desmarque para parar de gerar)</span>
          </label>
        )}
        {r && <p className="muted small">Mudar o valor não altera as contas já geradas, só os próximos meses.</p>}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Salvando…" : r ? "Salvar" : "Cadastrar"}
        </button>
      </form>
    </Modal>
  );
}
