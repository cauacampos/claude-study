import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Pencil, Plus, Receipt, X } from "lucide-react";
import { api } from "../../api/client";
import {
  PAYABLE_CATEGORIES,
  PAYABLE_PAY_METHODS,
  type CashSession,
  type Payable,
  type PayableCategory,
  type PayablePayMethod,
  type Supplier,
} from "../../api/types";
import { Modal } from "../../components/Modal";
import { brDate, centsInput, daysUntil, isoDate, money, parseCents } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { CATEGORY_LABEL, PAY_METHOD_LABEL, currentMonth, dueLabel, lateLabel, monthLabel, monthRange } from "./finance";
import { Feedback, SummaryCards, useSubmit } from "./ui";

// As pagas têm aba própria (Contas pagas), com os detalhes do pagamento.
type Filter = "aberto" | "vencida" | "cancelada";

const FILTERS: [Filter, string][] = [
  ["aberto", "Em aberto"],
  ["vencida", "Vencidas"],
  ["cancelada", "Canceladas"],
];

const EMPTY: Record<Filter, string> = {
  aberto: "Nenhuma conta a pagar em aberto.",
  vencida: "Nenhuma conta vencida.",
  cancelada: "Nenhuma conta cancelada com vencimento neste mês.",
};

/** Contas a pagar (dono e gerente): fornecedores, aluguel, energia, salários... */
export function PayablesTab({ onShowPaid }: { onShowPaid: () => void }) {
  const [filter, setFilter] = useState<Filter>("aberto");
  const [month, setMonth] = useState(currentMonth());
  const [category, setCategory] = useState<PayableCategory | "">("");
  const isDone = filter === "cancelada";
  // Em aberto e Vencidas saem da lista de pendentes (categoria filtrada aqui); só as encerradas pedem outra busca.
  const key = isDone ? `${filter}-${month}-${category}` : "pendentes";

  const loader = useCallback(async () => {
    const [pending, paidThisMonth, done, suppliers] = await Promise.all([
      api<Payable[]>("/payables", { query: { status: "pendente" } }),
      api<Payable[]>("/payables", { query: { status: "paga", ...paidRange(currentMonth()) } }),
      isDone
        ? api<Payable[]>("/payables", { query: { status: filter, ...monthRange(month), ...(category ? { category } : {}) } })
        : Promise.resolve(null),
      api<Supplier[]>("/suppliers"),
    ]);
    return { key, pending, paidThisMonth, done, suppliers };
  }, [key, isDone, filter, month, category]);
  const { data: result, error, refresh } = usePolling(loader, 30_000);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void refresh();
  }, [key, refresh]);
  const pending = result?.pending ?? null;

  const [done, setDone] = useState<string | null>(null);
  const [paidNow, setPaidNow] = useState(false);
  const [action, setAction] = useState<{ kind: "pagar" | "cancelar"; p: Payable } | { kind: "editar"; p: Payable | null } | null>(null);

  const byCategory = (l: Payable[]) => (category ? l.filter((p) => p.category === category) : l);
  const list = !result
    ? null
    : filter === "aberto"
      ? byCategory(result.pending)
      : filter === "vencida"
        ? byCategory(result.pending.filter((p) => p.overdue))
        : result.key === key
          ? result.done
          : null;
  const sum = (l: Payable[]) => l.reduce((s, p) => s + p.amountCents, 0);
  const overdue = pending?.filter((p) => p.overdue) ?? [];
  const week = pending?.filter((p) => !p.overdue && daysUntil(p.dueDate) <= 7) ?? [];

  const finish = async (message: string, paid = false) => {
    setAction(null);
    setDone(message);
    setPaidNow(paid);
    await refresh();
  };

  return (
    <>
      <Feedback done={done} error={error} />
      {paidNow && done && (
        <p className="finance-paid-link">
          <button type="button" className="btn btn--small" onClick={onShowPaid}>
            <Receipt size={16} aria-hidden /> Ver em Contas pagas
          </button>
        </p>
      )}
      <SummaryCards
        items={
          pending && result
            ? [
                { label: "Vencidas", value: money(sum(overdue)), hint: `${overdue.length} ${overdue.length === 1 ? "conta" : "contas"}`, tone: overdue.length ? "danger" : undefined },
                { label: "Vencem em até 7 dias", value: money(sum(week)), hint: `${week.length} ${week.length === 1 ? "conta" : "contas"}`, tone: week.length ? "warn" : undefined },
                { label: "Em aberto (total)", value: money(sum(pending)), hint: `${pending.length} ${pending.length === 1 ? "conta" : "contas"}` },
                {
                  label: `Pago em ${monthLabel(currentMonth())}`,
                  value: money(result.paidThisMonth.reduce((s, p) => s + (p.payment?.paidAmountCents ?? p.amountCents), 0)),
                  hint: `${result.paidThisMonth.length} ${result.paidThisMonth.length === 1 ? "conta" : "contas"} · pela data do pagamento`,
                },
              ]
            : []
        }
      />

      <div className="finance-filters">
        <div className="chips-scroll" role="group" aria-label="Filtrar contas a pagar">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" className="cat-tab" aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {label}
              {value === "aberto" && pending && <span className="tab__count">{pending.length}</span>}
              {value === "vencida" && pending && <span className="tab__count">{overdue.length}</span>}
            </button>
          ))}
        </div>
        <label className="field finance-month">
          <span>Categoria</span>
          <select value={category} onChange={(e) => setCategory(e.target.value as PayableCategory | "")}>
            <option value="">Todas</option>
            {PAYABLE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
        {isDone && (
          <label className="field finance-month">
            <span>Vencimento em</span>
            <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
        )}
        <button type="button" className="btn btn--small" onClick={() => setAction({ kind: "editar", p: null })}>
          <Plus size={16} aria-hidden /> Nova conta a pagar
        </button>
      </div>

      <section className="card list-card">
        {!list ? (
          <div className="skeleton skeleton--list" />
        ) : list.length === 0 ? (
          <p className="empty">{EMPTY[filter]}</p>
        ) : (
          <>
            <ul className="finance-list">
              {list.map((p) => {
                const days = daysUntil(p.dueDate);
                return (
                  <li key={p.id} className="finance-row">
                    <div className="finance-row__main">
                      <strong>{p.description}</strong>
                      <small className="muted">
                        {CATEGORY_LABEL[p.category]}
                        {p.supplier && ` · ${p.supplier}`} · vence {brDate(p.dueDate)}
                        {p.referenceMonth && ` · conta fixa de ${monthLabel(p.referenceMonth)}`}
                        {p.purchaseOrderId && ` · compra #${p.purchaseOrderId}`}
                        {p.status === "cancelada" && p.cancelReason && ` · cancelada: ${p.cancelReason}`}
                        {p.notes && ` · ${p.notes}`}
                      </small>
                    </div>
                    <div className="finance-row__value">
                      <strong>{money(p.amountCents)}</strong>
                      {p.status === "pendente" && (
                        <span className={`chip ${p.overdue ? "chip--danger" : days <= 2 ? "chip--warn" : ""}`}>{dueLabel(days)}</span>
                      )}
                    </div>
                    {p.status === "pendente" && (
                      <div className="finance-row__actions">
                        <button type="button" className="btn btn--small btn--primary" onClick={() => setAction({ kind: "pagar", p })}>
                          <Check size={14} aria-hidden /> Pagar
                        </button>
                        <button type="button" className="icon-btn icon-btn--ghost" aria-label={`Editar ${p.description}`} onClick={() => setAction({ kind: "editar", p })}>
                          <Pencil size={16} />
                        </button>
                        <button type="button" className="icon-btn icon-btn--ghost" aria-label={`Cancelar ${p.description}`} onClick={() => setAction({ kind: "cancelar", p })}>
                          <X size={16} />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="finance-total">
              <span className="muted">Total</span> <strong>{money(sum(list))}</strong>
            </p>
          </>
        )}
      </section>

      {action?.kind === "editar" && result && (
        <PayableModal
          payable={action.p}
          suppliers={result.suppliers}
          onClose={() => setAction(null)}
          onDone={(d) => finish(action.p ? `Conta "${d}" atualizada.` : `Conta "${d}" lançada.`)}
        />
      )}
      {action?.kind === "pagar" && (
        <PayModal
          payable={action.p}
          onClose={() => setAction(null)}
          onDone={() => finish(`"${action.p.description}" paga e enviada para Contas pagas.`, true)}
        />
      )}
      {action?.kind === "cancelar" && (
        <CancelModal payable={action.p} onClose={() => setAction(null)} onDone={() => finish(`"${action.p.description}" cancelada.`)} />
      )}
    </>
  );
}

/** "2026-12" → filtro pela data real do pagamento. */
function paidRange(ym: string) {
  const { from, to } = monthRange(ym);
  return { paidFrom: from, paidTo: to };
}

/** Mesmos limites da API (PAYABLE_PAY_LIMITS). */
const PAY_REFERENCE_MAX = 100;
const PAY_NOTES_MAX = 300;

/**
 * Quitar: forma, valor e data reais (juros/multa ou desconto), comprovante e observação.
 * "Dinheiro do caixa" sai da gaveta do caixa aberto (sangria).
 */
function PayModal({ payable: p, onClose, onDone }: { payable: Payable; onClose: () => void; onDone: () => Promise<void> }) {
  const [method, setMethod] = useState<PayablePayMethod | null>(null);
  const [amount, setAmount] = useState(centsInput(p.amountCents));
  const [date, setDate] = useState(isoDate(new Date()));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [cash, setCash] = useState<CashSession | null | undefined>(undefined);
  const { busy, error, setError, submit } = useSubmit();
  useEffect(() => {
    if (method !== "dinheiro_caixa" || cash !== undefined) return;
    api<CashSession | null>("/cash/current").then(setCash, () => setCash(null));
  }, [method, cash]);
  const cents = parseCents(amount);
  const diff = cents ? cents - p.amountCents : 0;
  const late = date ? Math.round((Date.parse(date) - Date.parse(p.dueDate)) / 86_400_000) : 0;
  return (
    <Modal title="Quitar conta" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!method) return setError("Escolha a forma de pagamento.");
          if (!cents) return setError("Informe o valor pago.");
          if (!date) return setError("Informe a data do pagamento.");
          void submit(async () => {
            await api(`/payables/${p.id}/pay`, {
              method: "POST",
              body: {
                method,
                paidAmountCents: cents,
                paidDate: date,
                ...(reference.trim() ? { reference: reference.trim() } : {}),
                ...(notes.trim() ? { notes: notes.trim() } : {}),
              },
            });
            await onDone();
          });
        }}
      >
        <p>
          {p.description}
          {p.supplier && ` (${p.supplier})`}: <strong>{money(p.amountCents)}</strong>, vencimento {brDate(p.dueDate)}.
        </p>
        <div className="field">
          <span id="pay-method-label">Forma de pagamento</span>
          <div className="chips-wrap pay-methods" role="group" aria-labelledby="pay-method-label">
            {PAYABLE_PAY_METHODS.map((m) => (
              <button key={m} type="button" className="cat-tab" aria-pressed={method === m} onClick={() => {
                  setMethod(m);
                  setError(null);
                  // Confere o caixa de novo a cada escolha (pode ter sido aberto enquanto isso).
                  if (m === "dinheiro_caixa") setCash(undefined);
                }}>
                {PAY_METHOD_LABEL[m]}
              </button>
            ))}
          </div>
          {method === "dinheiro_caixa" && (
            <small className={cash === null ? "alert" : "muted"}>
              {cash === undefined
                ? "Conferindo o caixa…"
                : cash === null
                  ? "Nenhum caixa aberto: abra o caixa ou escolha outra forma."
                  : `Sai da gaveta do caixa aberto como sangria (há ${money(cash.totals.expectedCashCents)} em dinheiro).`}
            </small>
          )}
        </div>
        <div className="field-row">
          <label className="field">
            <span>Valor pago (R$)</span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            {diff !== 0 && (
              <small className="muted">
                {diff > 0 ? `${money(diff)} de juros/multa` : `${money(-diff)} de desconto`}
              </small>
            )}
          </label>
          <label className="field">
            <span>Pago em</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            {date && <small className="muted">{lateLabel(late)}</small>}
          </label>
        </div>
        <label className="field">
          <span>Comprovante (opcional)</span>
          <input
            value={reference}
            maxLength={PAY_REFERENCE_MAX}
            onChange={(e) => setReference(e.target.value)}
            placeholder="ex.: autenticação, ID do Pix, nº do boleto"
          />
        </label>
        <label className="field">
          <span>Observação do pagamento (opcional)</span>
          <input value={notes} maxLength={PAY_NOTES_MAX} onChange={(e) => setNotes(e.target.value)} />
          <small className="muted">Use o ID da transação; não escreva CPF, chave Pix pessoal nem outros dados pessoais.</small>
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy || (method === "dinheiro_caixa" && !cash)}>
          {busy ? "Aguarde…" : method ? `Quitar com ${PAY_METHOD_LABEL[method]}` : "Quitar"}
        </button>
      </form>
    </Modal>
  );
}

/** Mesmo limite da API (PAYABLE_CANCEL_REASON_MAX). */
const CANCEL_REASON_MAX = 200;

/** Cancelar: o motivo é obrigatório e fica guardado com quem cancelou e quando. */
function CancelModal({ payable: p, onClose, onDone }: { payable: Payable; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const { busy, error, setError, submit } = useSubmit();
  return (
    <Modal title="Cancelar conta a pagar?" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) return setError("Informe o motivo do cancelamento.");
          void submit(async () => {
            await api(`/payables/${p.id}/cancel`, { method: "POST", body: { reason: reason.trim() } });
            await onDone();
          });
        }}
      >
        <p>
          {p.description} ({money(p.amountCents)}) sai da lista de contas a pagar. Fica registrado quem cancelou e quando.
          {p.recurringId !== null && " É de uma conta fixa: o mesmo mês não é gerado de novo."}
        </p>
        <label className="field">
          <span>Motivo</span>
          <textarea value={reason} rows={3} maxLength={CANCEL_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder="ex.: lançada em duplicidade" />
          <small className="muted">{reason.length}/{CANCEL_REASON_MAX}</small>
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary btn--danger" disabled={busy}>
          {busy ? "Aguarde…" : "Cancelar conta"}
        </button>
      </form>
    </Modal>
  );
}

function PayableModal({
  payable,
  suppliers,
  onClose,
  onDone,
}: {
  payable: Payable | null;
  suppliers: Supplier[];
  onClose: () => void;
  onDone: (description: string) => Promise<void>;
}) {
  const [description, setDescription] = useState(payable?.description ?? "");
  const [category, setCategory] = useState<PayableCategory>(payable?.category ?? "outros");
  const [supplierId, setSupplierId] = useState(payable?.supplierId ? String(payable.supplierId) : "");
  const [supplier, setSupplier] = useState(payable && !payable.supplierId ? (payable.supplier ?? "") : "");
  const [amount, setAmount] = useState(payable ? centsInput(payable.amountCents) : "");
  const [dueDate, setDueDate] = useState(payable?.dueDate ?? isoDate(new Date()));
  const [notes, setNotes] = useState(payable?.notes ?? "");
  const { busy, error, setError, submit } = useSubmit();

  return (
    <Modal title={payable ? "Editar conta a pagar" : "Nova conta a pagar"} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const cents = parseCents(amount);
          if (!description.trim()) return setError("Informe a descrição.");
          if (!cents) return setError("Informe o valor.");
          if (!dueDate) return setError("Informe o vencimento.");
          const body = {
            description: description.trim(),
            category,
            amountCents: cents,
            dueDate,
            notes: notes.trim() || (payable?.notes ? "" : undefined),
            // Apagar o nome livre numa edição limpa o fornecedor (undefined manteria o antigo).
            ...(supplierId ? { supplierId: Number(supplierId) } : { supplier: supplier.trim() || (payable?.supplier && !payable.supplierId ? "" : undefined) }),
          };
          void submit(async () => {
            await api(payable ? `/payables/${payable.id}` : "/payables", { method: payable ? "PATCH" : "POST", body });
            await onDone(description.trim());
          });
        }}
      >
        <label className="field">
          <span>Descrição</span>
          <input value={description} maxLength={120} onChange={(e) => setDescription(e.target.value)} placeholder="ex.: Conta de luz" />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Valor (R$)</span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" />
          </label>
          <label className="field">
            <span>Vencimento</span>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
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
            <span>Fornecedor</span>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">{payable?.supplierId ? "(manter)" : "Nenhum / outro"}</option>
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
        {!supplierId && !payable?.supplierId && (
          <label className="field">
            <span>A quem pagar (opcional)</span>
            <input value={supplier} maxLength={80} onChange={(e) => setSupplier(e.target.value)} placeholder="ex.: Companhia de energia" />
          </label>
        )}
        <label className="field">
          <span>Observação (opcional)</span>
          <input value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Salvando…" : payable ? "Salvar" : "Lançar"}
        </button>
      </form>
    </Modal>
  );
}
