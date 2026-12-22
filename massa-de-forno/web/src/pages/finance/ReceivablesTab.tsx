import { useCallback, useEffect, useRef, useState } from "react";
import { Banknote, Plus, X } from "lucide-react";
import { api } from "../../api/client";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import type { PaymentMethod, Receivable } from "../../api/types";
import { Modal } from "../../components/Modal";
import { addDays, brDate, brDateTime, daysUntil, isoDate, money, parseCents } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { currentMonth, dueLabel, methodName, monthRange } from "./finance";
import { ConfirmModal, Feedback, SummaryCards, useSubmit } from "./ui";

/** Mesmo limite da API (RECEIVABLE_CANCEL_REASON_MAX). */
const CANCEL_REASON_MAX = 200;

type Filter = "aberto" | "vencida" | "recebida" | "cancelada";

const FILTERS: [Filter, string][] = [
  ["aberto", "Em aberto"],
  ["vencida", "Vencidas"],
  ["recebida", "Recebidas"],
  ["cancelada", "Canceladas"],
];

const EMPTY: Record<Filter, string> = {
  aberto: "Nada a receber: vendas em dinheiro e Pix já entram recebidas.",
  vencida: "Nenhuma conta vencida.",
  recebida: "Nenhuma conta recebida com vencimento neste mês.",
  cancelada: "Nenhuma conta cancelada com vencimento neste mês.",
};

/** Contas a receber: cartão a cair, fiado e lançamentos manuais. */
export function ReceivablesTab() {
  const { user } = useAuth();
  // Cancelar é só da gestão (a API recusa o caixa com 403).
  const canCancel = can(user, ADMIN);
  const [filter, setFilter] = useState<Filter>("aberto");
  const [month, setMonth] = useState(currentMonth());
  const isDone = filter === "recebida" || filter === "cancelada";
  // Em aberto e Vencidas saem da lista de pendentes; só as encerradas pedem outra busca.
  const key = isDone ? `${filter}-${month}` : "pendentes";

  const loader = useCallback(async () => {
    const [pending, methods, done] = await Promise.all([
      api<Receivable[]>("/receivables", { query: { status: "pendente" } }),
      // Com as desativadas: contas antigas ainda mostram o nome da forma (os selects filtram as ativas).
      api<PaymentMethod[]>("/payment-methods", { query: { includeInactive: true } }),
      isDone
        ? api<Receivable[]>("/receivables", { query: { status: filter, ...monthRange(month) } })
        : Promise.resolve(null),
    ]);
    return { key, pending, methods, done };
  }, [key, isDone, filter, month]);
  const { data: result, error, refresh } = usePolling(loader, 30_000);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void refresh();
  }, [key, refresh]);
  // O resumo vem das pendentes, que não dependem do filtro: mostra mesmo durante a troca.
  const pending = result?.pending ?? null;
  const methods = result?.methods;

  const [done, setDone] = useState<string | null>(null);
  const [action, setAction] = useState<{ kind: "caiu" | "pagou" | "cancelar"; r: Receivable } | "nova" | null>(null);

  const list = !result
    ? null
    : filter === "aberto"
      ? result.pending
      : filter === "vencida"
        ? result.pending.filter((r) => r.overdue)
        : result.key === key
          ? result.done
          : null;
  const sum = (l: Receivable[]) => l.reduce((s, r) => s + r.amountCents, 0);
  const overdue = pending?.filter((r) => r.overdue) ?? [];
  const week = pending?.filter((r) => !r.overdue && daysUntil(r.dueDate) <= 7) ?? [];

  const finish = async (message: string) => {
    setAction(null);
    setDone(message);
    await refresh();
  };

  return (
    <>
      <Feedback done={done} error={error} />
      <SummaryCards
        items={
          pending
            ? [
                { label: "Em aberto", value: money(sum(pending)), hint: `${pending.length} ${pending.length === 1 ? "conta" : "contas"}` },
                { label: "Vencidas", value: money(sum(overdue)), hint: `${overdue.length} ${overdue.length === 1 ? "conta" : "contas"}`, tone: overdue.length ? "danger" : undefined },
                { label: "Caem em até 7 dias", value: money(sum(week)), hint: `líquido ${money(week.reduce((s, r) => s + r.netCents, 0))}` },
              ]
            : []
        }
      />

      <div className="finance-filters">
        <div className="chips-scroll" role="group" aria-label="Filtrar contas a receber">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" className="cat-tab" aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {label}
              {value === "aberto" && pending && <span className="tab__count">{pending.length}</span>}
              {value === "vencida" && pending && <span className="tab__count">{overdue.length}</span>}
            </button>
          ))}
        </div>
        {isDone && (
          <label className="field finance-month">
            <span>Vencimento em</span>
            <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
        )}
        <button type="button" className="btn btn--small" onClick={() => setAction("nova")}>
          <Plus size={16} aria-hidden /> Nova conta a receber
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
              {list.map((r) => {
                const days = daysUntil(r.dueDate);
                return (
                  <li key={r.id} className="finance-row">
                    <div className="finance-row__main">
                      <strong>{r.description}</strong>
                      <small className="muted">
                        {methodName(methods, r.paymentMethod)}
                        {r.customerName && ` · ${r.customerName}`} · vence {brDate(r.dueDate)}
                        {r.status === "recebida" && r.receivedAt && ` · recebida ${brDateTime(r.receivedAt)}`}
                        {r.notes && ` · ${r.notes}`}
                        {r.status === "cancelada" && r.cancelReason && ` · cancelada: ${r.cancelReason}`}
                      </small>
                    </div>
                    <div className="finance-row__value">
                      <strong>{money(r.amountCents)}</strong>
                      {r.feeCents > 0 && <small className="muted">líquido {money(r.netCents)}</small>}
                      {r.status === "pendente" && (
                        <span className={`chip ${r.overdue ? "chip--danger" : days <= 2 ? "chip--warn" : ""}`}>{dueLabel(days)}</span>
                      )}
                    </div>
                    {r.status === "pendente" && (
                      <div className="finance-row__actions">
                        <button type="button" className="btn btn--small" onClick={() => setAction({ kind: "caiu", r })}>
                          Caiu na conta
                        </button>
                        <button type="button" className="btn btn--small" onClick={() => setAction({ kind: "pagou", r })}>
                          <Banknote size={14} aria-hidden /> Cliente pagou
                        </button>
                        {canCancel && (
                          <button type="button" className="icon-btn icon-btn--ghost" aria-label={`Cancelar ${r.description}`} onClick={() => setAction({ kind: "cancelar", r })}>
                            <X size={16} />
                          </button>
                        )}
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

      {action === "nova" && methods && (
        <NewReceivableModal methods={methods} onClose={() => setAction(null)} onDone={(d) => finish(`Conta "${d}" lançada.`)} />
      )}
      {action && action !== "nova" && action.kind === "caiu" && (
        <ConfirmModal
          title="O dinheiro caiu na conta?"
          confirmLabel="Sim, dar baixa"
          onClose={() => setAction(null)}
          onConfirm={async () => {
            await api(`/receivables/${action.r.id}/receive`, { method: "POST", body: {} });
            await finish(`"${action.r.description}" recebida.`);
          }}
        >
          <p>
            {action.r.description}: <strong>{money(action.r.netCents)}</strong> líquido
            {action.r.feeCents > 0 && ` (${money(action.r.amountCents)} menos ${money(action.r.feeCents)} de taxa)`}. Use para o repasse
            do cartão ou um depósito; não passa pelo caixa.
          </p>
        </ConfirmModal>
      )}
      {action && action !== "nova" && action.kind === "pagou" && methods && (
        <PaidModal receivable={action.r} methods={methods} onClose={() => setAction(null)} onDone={() => finish(`"${action.r.description}" recebida no caixa.`)} />
      )}
      {canCancel && action && action !== "nova" && action.kind === "cancelar" && (
        <CancelModal receivable={action.r} onClose={() => setAction(null)} onDone={() => finish(`"${action.r.description}" cancelada.`)} />
      )}
    </>
  );
}

/** Cancelar (dono/gerente): o motivo é obrigatório e fica guardado com quem cancelou e quando. */
function CancelModal({ receivable: r, onClose, onDone }: { receivable: Receivable; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const { busy, error, setError, submit } = useSubmit();
  return (
    <Modal title="Cancelar conta a receber?" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) return setError("Informe o motivo do cancelamento.");
          void submit(async () => {
            await api(`/receivables/${r.id}/cancel`, { method: "POST", body: { reason: reason.trim() } });
            await onDone();
          });
        }}
      >
        <p>
          {r.description} ({money(r.amountCents)}) deixa de ser cobrada. Use quando o valor não vai mais entrar (ex.: lançada por
          engano). Fica registrado quem cancelou e quando.
        </p>
        <label className="field">
          <span>Motivo</span>
          <textarea value={reason} rows={3} maxLength={CANCEL_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder="ex.: lançada em duplicidade" />
          <small className="muted">
            {reason.length}/{CANCEL_REASON_MAX} · não escreva dados do cliente aqui
          </small>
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

/** O cliente veio pagar (ex.: quitar o fiado): entra no caixa aberto com a forma escolhida. */
function PaidModal({ receivable: r, methods, onClose, onDone }: { receivable: Receivable; methods: PaymentMethod[]; onClose: () => void; onDone: () => Promise<void> }) {
  const usable = methods.filter((m) => m.active && !m.requiresCustomer);
  const [method, setMethod] = useState(usable[0]?.code ?? "");
  const { busy, error, setError, submit } = useSubmit();
  const chosen = usable.find((m) => m.code === method);
  const fee = chosen ? Math.round((r.amountCents * chosen.feePercent) / 100) : 0;
  return (
    <Modal title="Cliente pagou" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!method) return setError("Escolha a forma de pagamento.");
          void submit(async () => {
            await api(`/receivables/${r.id}/receive`, { method: "POST", body: { paymentMethod: method } });
            await onDone();
          });
        }}
      >
        <p>
          {r.description}: <strong>{money(r.amountCents)}</strong>
          {r.customerName && ` de ${r.customerName}`}. Entra no caixa aberto.
        </p>
        <label className="field">
          <span>Como pagou</span>
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {usable.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {fee > 0 && <p className="muted small">Taxa de {chosen!.feePercent}%: entra {money(r.amountCents - fee)} líquido.</p>}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Aguarde…" : "Confirmar recebimento"}
        </button>
      </form>
    </Modal>
  );
}

function NewReceivableModal({ methods, onClose, onDone }: { methods: PaymentMethod[]; onClose: () => void; onDone: (description: string) => Promise<void> }) {
  const active = methods.filter((m) => m.active);
  const [description, setDescription] = useState("");
  const [method, setMethod] = useState(active.find((m) => m.code === "outros")?.code ?? active[0]?.code ?? "");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState(isoDate(addDays(new Date(), 7)));
  const [customer, setCustomer] = useState("");
  const [notes, setNotes] = useState("");
  const { busy, error, setError, submit } = useSubmit();
  const chosen = active.find((m) => m.code === method);

  return (
    <Modal title="Nova conta a receber" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const cents = parseCents(amount);
          if (!description.trim()) return setError("Informe a descrição.");
          if (!cents) return setError("Informe o valor.");
          if (!dueDate) return setError("Informe a data prevista.");
          if (chosen?.requiresCustomer && !customer.trim()) return setError(`"${chosen.name}" exige o nome do cliente.`);
          void submit(async () => {
            await api("/receivables", {
              method: "POST",
              body: {
                description: description.trim(),
                paymentMethod: method,
                amountCents: cents,
                dueDate,
                customerName: customer.trim() || undefined,
                notes: notes.trim() || undefined,
              },
            });
            await onDone(description.trim());
          });
        }}
      >
        <p className="muted small">Para valores que não vêm de uma venda no sistema (ex.: encomenda para festa paga depois).</p>
        <label className="field">
          <span>Descrição</span>
          <input value={description} maxLength={120} onChange={(e) => setDescription(e.target.value)} placeholder="ex.: Encomenda aniversário" />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Valor (R$)</span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" />
          </label>
          <label className="field">
            <span>Data prevista</span>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span>Forma</span>
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              {active.map((m) => (
                <option key={m.code} value={m.code}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Cliente{chosen?.requiresCustomer ? "" : " (opcional)"}</span>
            <input value={customer} maxLength={80} onChange={(e) => setCustomer(e.target.value)} />
          </label>
        </div>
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
          {busy ? "Salvando…" : "Lançar"}
        </button>
      </form>
    </Modal>
  );
}
