import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../../api/client";
import { PAYABLE_CATEGORIES, PAYABLE_PAY_METHODS, type Payable, type PayableCategory, type PayablePayMethod } from "../../api/types";
import { brDate, brDateTime, money } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { CATEGORY_LABEL, PAY_METHOD_LABEL, currentMonth, lateLabel, monthLabel, monthRange } from "./finance";
import { Feedback, SummaryCards } from "./ui";

const paid = (p: Payable) => p.payment?.paidAmountCents ?? p.amountCents;

/**
 * Contas pagas (dono e gerente): toda conta a pagar quitada vem para cá na hora, com os detalhes
 * da transação (forma, valor e data reais, juros/desconto, comprovante, quem registrou, caixa).
 */
export function PaidTab() {
  const [month, setMonth] = useState(currentMonth());
  const [category, setCategory] = useState<PayableCategory | "">("");
  const [method, setMethod] = useState<PayablePayMethod | "">("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const key = `${month}-${category}`;

  const loader = useCallback(async () => {
    const { from, to } = monthRange(month);
    const list = await api<Payable[]>("/payables", {
      query: { status: "paga", paidFrom: from, paidTo: to, ...(category ? { category } : {}) },
    });
    return { key, list };
  }, [key, month, category]);
  const { data, error, refresh } = usePolling(loader, 15_000);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void refresh();
  }, [key, refresh]);

  const term = search.trim().toLowerCase();
  const list =
    data && data.key === key
      ? data.list.filter(
          (p) =>
            (!method || p.payment?.method === method) &&
            (!term ||
              [p.description, p.supplier, p.payment?.reference, p.payment?.notes, p.notes].some((t) => t?.toLowerCase().includes(term))),
        )
      : null;
  const total = list?.reduce((s, p) => s + paid(p), 0) ?? 0;
  const interest = list?.reduce((s, p) => s + Math.max(0, p.payment?.adjustmentCents ?? 0), 0) ?? 0;
  const discount = list?.reduce((s, p) => s + Math.max(0, -(p.payment?.adjustmentCents ?? 0)), 0) ?? 0;
  const late = list?.filter((p) => (p.payment?.daysLate ?? 0) > 0).length ?? 0;
  const count = (n: number) => `${n} ${n === 1 ? "conta" : "contas"}`;

  return (
    <>
      <Feedback done={null} error={error} />
      <SummaryCards
        items={
          list
            ? [
                { label: `Pago em ${monthLabel(month)}`, value: money(total), hint: count(list.length) },
                { label: "Juros e multas", value: money(interest), tone: interest ? "warn" : undefined, hint: late ? `${count(late)} paga${late === 1 ? "" : "s"} com atraso` : "nenhuma com atraso" },
                { label: "Descontos obtidos", value: money(discount), tone: discount ? "ok" : undefined },
              ]
            : []
        }
      />

      <div className="finance-filters">
        <label className="field finance-month">
          <span>Pagas em</span>
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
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
        <label className="field finance-month">
          <span>Forma</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as PayablePayMethod | "")}>
            <option value="">Todas</option>
            {PAYABLE_PAY_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAY_METHOD_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        <label className="field finance-search">
          <span>Buscar</span>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="descrição, fornecedor, comprovante" />
        </label>
      </div>

      <section className="card list-card">
        {!list ? (
          <div className="skeleton skeleton--list" />
        ) : list.length === 0 ? (
          <p className="empty">{term || method ? "Nenhuma conta paga com esses filtros." : `Nenhuma conta paga em ${monthLabel(month)}.`}</p>
        ) : (
          <>
            <ul className="finance-list">
              {list.map((p) => {
                const pay = p.payment;
                const expanded = open === p.id;
                return (
                  <li key={p.id} className="paid-row">
                    <button
                      type="button"
                      className="finance-row paid-row__head"
                      aria-expanded={expanded}
                      aria-controls={`paga-${p.id}`}
                      onClick={() => setOpen(expanded ? null : p.id)}
                    >
                      <span className="finance-row__main">
                        <strong>{p.description}</strong>
                        <small className="muted">
                          {pay ? `${brDate(pay.paidDate)} · ${pay.method ? PAY_METHOD_LABEL[pay.method] : "Forma não informada"}` : ""}
                          {p.supplier && ` · ${p.supplier}`} · {CATEGORY_LABEL[p.category]}
                        </small>
                      </span>
                      <span className="finance-row__value">
                        <strong>{money(paid(p))}</strong>
                        {pay && pay.adjustmentCents > 0 && <span className="chip chip--warn">+{money(pay.adjustmentCents)} juros/multa</span>}
                        {pay && pay.adjustmentCents < 0 && <span className="chip chip--ok">{money(-pay.adjustmentCents)} de desconto</span>}
                      </span>
                      <ChevronDown size={18} aria-hidden className={`paid-row__chevron ${expanded ? "is-open" : ""}`} />
                    </button>
                    {expanded && (
                      <dl className="order-detail__info paid-row__details" id={`paga-${p.id}`}>
                        <dt>Forma</dt>
                        <dd>{pay?.method ? PAY_METHOD_LABEL[pay.method] : "Não informada (paga antes do registro de detalhes)"}</dd>
                        <dt>Valor da conta</dt>
                        <dd>{money(p.amountCents)}</dd>
                        <dt>Valor pago</dt>
                        <dd>
                          {money(paid(p))}
                          {pay && pay.adjustmentCents !== 0 &&
                            ` (${pay.adjustmentCents > 0 ? `${money(pay.adjustmentCents)} de juros/multa` : `${money(-pay.adjustmentCents)} de desconto`})`}
                        </dd>
                        <dt>Vencimento</dt>
                        <dd>{brDate(p.dueDate)}</dd>
                        <dt>Pago em</dt>
                        <dd>{pay ? `${brDate(pay.paidDate)} · ${lateLabel(pay.daysLate)}` : "—"}</dd>
                        <dt>Registrado</dt>
                        <dd>
                          {p.paidAt
                            ? `${brDateTime(p.paidAt)} às ${new Date(p.paidAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
                            : "—"}
                          {pay?.paidByName ? ` por ${pay.paidByName}` : ""}
                        </dd>
                        {pay?.cashSessionId && (
                          <>
                            <dt>Caixa</dt>
                            <dd>Saiu da gaveta do caixa #{pay.cashSessionId} (sangria)</dd>
                          </>
                        )}
                        <dt>Comprovante</dt>
                        <dd>{pay?.reference || "—"}</dd>
                        {pay?.notes && (
                          <>
                            <dt>Obs. do pagamento</dt>
                            <dd>{pay.notes}</dd>
                          </>
                        )}
                        <dt>Categoria</dt>
                        <dd>{CATEGORY_LABEL[p.category]}</dd>
                        {p.supplier && (
                          <>
                            <dt>Fornecedor</dt>
                            <dd>{p.supplier}</dd>
                          </>
                        )}
                        {(p.purchaseOrderId || p.referenceMonth) && (
                          <>
                            <dt>Origem</dt>
                            <dd>
                              {p.purchaseOrderId ? `Pedido de compra #${p.purchaseOrderId}` : `Conta fixa de ${monthLabel(p.referenceMonth!)}`}
                            </dd>
                          </>
                        )}
                        {p.notes && (
                          <>
                            <dt>Obs. da conta</dt>
                            <dd>{p.notes}</dd>
                          </>
                        )}
                        <dt>Nº da conta</dt>
                        <dd>#{p.id}</dd>
                      </dl>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="finance-total">
              <span className="muted">Total pago</span> <strong>{money(total)}</strong>
            </p>
          </>
        )}
      </section>
    </>
  );
}
