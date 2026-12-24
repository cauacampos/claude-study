import { useEffect, useMemo, useRef, useState } from "react";
import { Banknote, ChefHat, FileText, Plus, Trash2, X } from "lucide-react";
import { api } from "../../api/client";
import type { Bill, LoyaltyReward, Order, PaymentMethod } from "../../api/types";
import { isoDate, money } from "../../lib/format";
import { isWaitingCustomerOrder, orderStatusLabel } from "../../lib/orders";
import { parseMoney } from "../pos/cart";
import { Modal } from "../../components/Modal";
import { Stepper } from "../pos/Stepper";
import { centsToInput, changeOf, lineCents, splitShares, toPayments, type PayLine } from "./payments";

export type Target = { kind: "bill"; bill: Bill } | { kind: "order"; order: Order };

/** Taxa de serviço padrão da casa ao religar (a mesma do PDV). */
const SERVICE_FEE = 10;

interface Props {
  target: Target;
  methods: PaymentMethod[];
  cashOpen: boolean;
  canDiscount: boolean;
  /** Algo mudou na conta (pagamento parcial, taxa, entrega): recarregar. */
  /** Recarrega os dados; o painel espera terminar antes de liberar os botões. */
  onChanged: () => Promise<void> | void;
  /** Conta/pedido encerrado: mensagem para mostrar na tela. */
  onDone: (message: string) => void;
  onClose: () => void;
}

export function targetTitle(t: Target) {
  if (t.kind === "bill") {
    const nums = t.bill.tables.map((x) => x.number);
    return nums.length > 1 ? `Mesas ${nums.join(" + ")}` : `Mesa ${t.bill.tableNumber}`;
  }
  return `${t.order.type === "delivery" ? "Delivery" : "Balcão"} #${t.order.id}`;
}

let nextLineId = 1;

export function CheckoutPanel({ target, methods, cashOpen, canDiscount, onChanged, onDone, onClose }: Props) {
  const bill = target.kind === "bill" ? target.bill : null;
  const order = target.kind === "order" ? target.order : null;
  const orders = bill ? bill.orders.filter((o) => o.status !== "cancelado") : [order!];
  // Comandas individuais com algo a pagar (a parte "geral", sem comanda, vai com a conta toda).
  const openParts = bill ? bill.parts.filter((p) => p.tabId !== null && p.remainingCents > 0) : [];

  /** Conta inteira (null) ou só uma comanda. */
  const [tabId, setTabId] = useState<number | null>(null);
  // Comanda paga some de openParts: o painel volta sozinho para a conta toda.
  const part = tabId !== null ? openParts.find((p) => p.tabId === tabId) ?? null : null;
  const whole = !part;

  const currentDiscount = bill ? bill.totals.discountCents : order!.totals.discountCents;
  const [discountText, setDiscountText] = useState(currentDiscount ? centsToInput(currentDiscount) : "");
  const discount = canDiscount && whole ? parseMoney(discountText) : currentDiscount;

  const [lines, setLines] = useState<PayLine[]>([]);
  const [people, setPeople] = useState(2);
  /** Partes da divisão já recebidas: as próximas são calculadas só entre quem falta. */
  const [sharesPaid, setSharesPaid] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  /** A comanda escolhida acabou de ser paga por este painel (não é surpresa ela sumir). */
  const paidTabHere = useRef(false);

  // A comanda escolhida sumiu (paga em outro lugar, itens cancelados): volta para a conta toda
  // sem levar junto os valores lançados para ela.
  useEffect(() => {
    if (tabId === null || part) return;
    setTabId(null);
    setLines([]);
    if (!paidTabHere.current) setError("Essa comanda já não tem saldo. Voltamos para a conta toda; lance de novo.");
    paidTabHere.current = false;
  }, [tabId, part]);

  // Quanto falta pagar no que foi escolhido (já com o desconto digitado).
  const due = useMemo(() => {
    // A API limita a comanda ao que falta na conta (pode ter havido parcial na conta toda).
    if (part) return Math.min(part.remainingCents, bill!.totals.remainingCents);
    const d = discount ?? currentDiscount;
    if (bill) return Math.max(0, bill.totals.totalCents + bill.totals.discountCents - d - bill.totals.paidCents);
    return Math.max(0, order!.totals.totalCents + order!.totals.discountCents - d);
  }, [part, discount, currentDiscount, bill, order]);

  const amounts = lines.map(lineCents);
  const invalidLine = amounts.some((a) => a === null || a === 0);
  const sum = amounts.reduce<number>((s, a) => s + (a ?? 0), 0);
  const change = lines.reduce((s, l) => s + (methods.find((m) => m.code === l.method)?.isCash ? changeOf(l) : 0), 0);
  const customerName = part ? part.label : bill ? bill.customerName : order!.customerName;
  const needsCustomer = lines.some((l) => methods.find((m) => m.code === l.method)?.requiresCustomer) && !customerName;
  const missingDate = lines.some((l) => methods.find((m) => m.code === l.method)?.settlementDays === null && !l.dueDate);
  const pending = bill ? bill.pendingOrderIds : [];
  const discountTooBig =
    discount !== null &&
    (bill
      ? whole && bill.totals.totalCents + bill.totals.discountCents - discount < bill.totals.paidCents
      : // A gorjeta é da equipe: o desconto não pode passar de itens + taxas.
        discount > order!.totals.totalCents + order!.totals.discountCents - order!.totals.tipCents);

  // O que o botão principal faz.
  type Action = { label: string; run: () => Promise<void> } | { label: string; blocked: true };
  const action: Action = (() => {
    if (!cashOpen) return { label: "Abra o caixa para receber", blocked: true };
    if (discount === null) return { label: "Desconto inválido", blocked: true };
    if (discountTooBig)
      return { label: bill ? "Desconto deixa a conta abaixo do já pago" : "Desconto maior que o pedido", blocked: true };
    if (invalidLine) return { label: "Informe o valor de cada pagamento", blocked: true };
    if (sum > due) return { label: `Passou ${money(sum - due)} do que falta`, blocked: true };
    if (needsCustomer) return { label: "Fiado precisa do nome do cliente", blocked: true };
    if (missingDate) return { label: "Informe a data do pagamento", blocked: true };
    const payments = toPayments(lines, methods);
    const discountBody = canDiscount && whole && discount !== currentDiscount ? { discountCents: discount } : {};

    if (order) {
      if (sum !== due) return { label: due ? `Faltam ${money(due - sum)}` : "Fechar pedido", blocked: true };
      if (due === 0 && lines.length) return { label: "Nada a cobrar", blocked: true };
      return {
        label: `Receber e fechar ${money(due)}`,
        run: async () => {
          const r = await api<{ loyaltyReward: LoyaltyReward | null }>(`/orders/${order.id}/close`, {
            method: "POST",
            body: { payments, ...discountBody },
          });
          onDone(finishMessage(`${targetTitle(target)} pago e fechado.`, change, r.loyaltyReward));
        },
      };
    }

    const b = bill!;
    if (part) {
      if (sum === 0) return { label: `Lance o pagamento de ${part.label}`, blocked: true };
      return {
        label: `Receber ${money(sum)} de ${part.label}`,
        run: async () => {
          await api(`/bills/${b.id}/pay`, { method: "POST", body: { tabId: part.tabId ?? undefined, payments } });
          paidTabHere.current = sum === due;
          setLines([]);
          await onChanged();
        },
      };
    }
    if (sum > 0 && sum < due) {
      return {
        label: `Receber ${money(sum)} (parcial)`,
        run: async () => {
          await api(`/bills/${b.id}/pay`, { method: "POST", body: { payments } });
          // Cada linha com a parte de uma pessoa (sem valor mudado) conta como uma pessoa que pagou.
          // (Só se ainda for uma das partes atuais: mudou o número de pessoas ou o desconto, não conta.)
          const current = splitShares(due, Math.max(1, people - sharesPaid));
          const paidShares = lines.filter(
            (l) => l.shareCents !== undefined && lineCents(l) === l.shareCents && current.includes(l.shareCents),
          ).length;
          if (paidShares) setSharesPaid((n) => n + paidShares);
          setLines([]);
          await onChanged();
        },
      };
    }
    if (sum < due) return { label: `Faltam ${money(due - sum)}`, blocked: true };
    if (pending.length) return { label: "Há pedidos não entregues", blocked: true };
    return {
      label: due ? `Receber ${money(due)} e fechar` : "Fechar conta e liberar mesa",
      run: async () => {
        const r = await api<{ loyaltyReward: LoyaltyReward | null }>(`/bills/${b.id}/close`, {
          method: "POST",
          body: { payments, ...discountBody },
        });
        onDone(finishMessage(`${targetTitle(target)}: conta fechada e mesa liberada.`, change, r.loyaltyReward));
      },
    };
  })();

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
    } finally {
      setBusy(false);
    }
  }

  function addLine(m: PaymentMethod, amountCents = Math.max(0, due - sum)) {
    setLines((ls) => [
      ...ls,
      { id: nextLineId++, method: m.code, amount: amountCents ? centsToInput(amountCents) : "", received: "", dueDate: isoDate(new Date()) },
    ]);
  }
  const patch = (id: number, p: Partial<PayLine>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...p } : l)));

  /** Garçom esqueceu de marcar: leva até "entregue" um pedido que a cozinha já recebeu. */
  function markDelivered(orderId: number) {
    void run(async () => {
      // Os dados da tela podem ter até 15 s: confere agora se entrou item novo, ainda não enviado.
      const fresh = await api<Order>(`/orders/${orderId}`);
      if (fresh.items.some((i) => i.status === "pendente")) {
        await onChanged();
        throw new Error(`O pedido #${orderId} tem item ainda não enviado à cozinha.`);
      }
      let status = fresh.status;
      try {
        for (let i = 0; i < 3 && status !== "entregue"; i++) {
          status = (await api<Order>(`/orders/${orderId}/advance`, { method: "POST" })).status;
        }
      } finally {
        await onChanged();
      }
      if (status !== "entregue") throw new Error(`O pedido #${orderId} não chegou a "entregue"; confira na cozinha.`);
    });
  }
  /** Pedido com item ainda não enviado à cozinha: o atalho enviaria e entregaria na hora. */
  const notSent = (id: number) => orders.find((o) => o.id === id)?.items.some((i) => i.status === "pendente") ?? false;

  function toggleServiceFee(on: boolean) {
    void run(async () => {
      await api(`/bills/${bill!.id}`, { method: "PATCH", body: { serviceFeePercent: on ? SERVICE_FEE : 0 } });
      await onChanged();
    });
  }

  const peopleLeft = Math.max(1, people - sharesPaid);
  const shares = splitShares(due, peopleLeft);
  const totals = bill ? bill.totals : order!.totals;

  return (
    <aside className="card pos-panel checkout" aria-label="Pagamento">
      <header className="pos-panel__head">
        <h2>
          {targetTitle(target)}
          {customerName && <small className="muted checkout__who">{customerName}</small>}
        </h2>
        {bill && (
          <button
            type="button"
            className="btn btn--small"
            onClick={() =>
              void run(async () => setReceipt(await api<string>(`/bills/${bill.id}/receipt`, { text: true })))
            }
          >
            <FileText size={14} aria-hidden /> Pré-conta
          </button>
        )}
        <button type="button" className="icon-btn icon-btn--ghost pos-panel__close" onClick={onClose} aria-label="Fechar pagamento">
          <X size={18} />
        </button>
      </header>

      <div className="pos-panel__body">
        {order?.type === "delivery" && (order.deliveryAddress || order.customerPhone) && (
          <p className="muted small">{[order.customerPhone, order.deliveryAddress].filter(Boolean).join(" · ")}</p>
        )}

        {order && isWaitingCustomerOrder(order) && (
          <p className="alert" role="status">
            Pedido do site ainda <strong>a confirmar</strong>: ao receber o pagamento, ele é confirmado e vai para a cozinha.
          </p>
        )}

        <section className="pos-section">
          <h3>Consumo</h3>
          <ul className="bill-items">
            {orders.map((o) => (
              <li key={o.id}>
                {bill && (
                  <div className="bill-items__order">
                    <span>Pedido #{o.id}</span>
                    <span className={`chip ${pending.includes(o.id) ? "chip--warn" : "chip--ok"}`}>
                      {orderStatusLabel(o)}
                    </span>
                  </div>
                )}
                {o.items
                  .filter((i) => i.status !== "cancelado")
                  .map((i) => (
                    <div key={i.id} className="bill-items__line">
                      <span>
                        {i.quantity}× {i.productName}
                        {i.children.length > 0 && (
                          <small className="muted"> ({i.children.map((c) => c.productName).join(", ")})</small>
                        )}
                      </span>
                      <span>{i.totalCents ? money(i.totalCents) : "grátis"}</span>
                    </div>
                  ))}
              </li>
            ))}
          </ul>
        </section>

        {pending.length > 0 && (
          <div className="alert" role="status">
            <p>
              <ChefHat size={16} aria-hidden /> Para fechar a conta, todos os pedidos precisam estar entregues.
            </p>
            <div className="checkout__pending">
              {pending.map((id) =>
                notSent(id) ? (
                  <span key={id} className="small">
                    Pedido #{id} ainda não foi enviado à cozinha.
                  </span>
                ) : (
                  <button key={id} type="button" className="btn btn--small" disabled={busy} onClick={() => markDelivered(id)}>
                    Marcar #{id} como entregue
                  </button>
                ),
              )}
            </div>
          </div>
        )}

        {bill && openParts.length > 0 && (
          <section className="pos-section">
            <h3>O que pagar</h3>
            <div className="chips-scroll" role="radiogroup" aria-label="O que pagar">
              <button type="button" role="radio" aria-checked={whole} className="cat-tab" onClick={() => { setTabId(null); setLines([]); }}>
                Conta toda <span className="tab__count">{money(bill.totals.remainingCents)}</span>
              </button>
              {openParts.map((p) => (
                <button
                  key={p.tabId}
                  type="button"
                  role="radio"
                  aria-checked={tabId === p.tabId}
                  className="cat-tab"
                  onClick={() => {
                    setTabId(p.tabId);
                    setLines([]);
                  }}
                >
                  {p.label} <span className="tab__count">{money(p.remainingCents)}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="pos-section">
          <h3>Valores</h3>
          {bill && (
            <label className="checkout__switch">
              <span>Taxa de serviço ({bill.serviceFeePercent || SERVICE_FEE}%)</span>
              <span className="switch">
                <input
                  type="checkbox"
                  checked={bill.serviceFeePercent > 0}
                  disabled={busy}
                  onChange={(e) => toggleServiceFee(e.target.checked)}
                  aria-label="Cobrar taxa de serviço"
                />
                <span className="switch__track" />
              </span>
            </label>
          )}
          {canDiscount && whole && (
            <label className="field">
              <span>Desconto (R$)</span>
              <input
                inputMode="decimal"
                value={discountText}
                onChange={(e) => setDiscountText(e.target.value)}
                placeholder="0,00"
                aria-invalid={discount === null || discountTooBig}
              />
            </label>
          )}
          <dl className="totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{money(totals.subtotalCents)}</dd>
            </div>
            {totals.serviceFeeCents > 0 && (
              <div>
                <dt>Serviço</dt>
                <dd>{money(totals.serviceFeeCents)}</dd>
              </div>
            )}
            {order && order.totals.deliveryFeeCents > 0 && (
              <div>
                <dt>Entrega</dt>
                <dd>{money(order.totals.deliveryFeeCents)}</dd>
              </div>
            )}
            {whole && (discount ?? 0) > 0 && (
              <div>
                <dt>Desconto</dt>
                <dd>− {money(discount ?? 0)}</dd>
              </div>
            )}
            {order && order.totals.tipCents > 0 && (
              <div>
                <dt>Gorjeta</dt>
                <dd>{money(order.totals.tipCents)}</dd>
              </div>
            )}
            {bill && bill.totals.paidCents > 0 && (
              <div>
                <dt>Já pago</dt>
                <dd>− {money(bill.totals.paidCents)}</dd>
              </div>
            )}
            <div className="totals__total">
              <dt>{part ? `Falta (${part.label})` : "Falta pagar"}</dt>
              <dd>{money(due)}</dd>
            </div>
          </dl>
        </section>

        <section className="pos-section">
          <h3>Pagamento</h3>
          <div className="checkout__methods">
            {methods.map((m) => (
              <button key={m.code} type="button" className="btn btn--small" onClick={() => addLine(m)} disabled={due === 0}>
                <Plus size={14} aria-hidden /> {m.name}
              </button>
            ))}
          </div>
          {lines.length === 0 ? (
            <p className="muted small">
              {due === 0 ? "Nada a cobrar." : "Toque numa forma de pagamento. Dá para misturar várias (ex.: parte no Pix, parte no cartão)."}
            </p>
          ) : (
            <ul className="pay-lines">
              {lines.map((l) => {
                const m = methods.find((x) => x.code === l.method);
                const c = m?.isCash ? changeOf(l) : 0;
                return (
                  <li key={l.id} className="pay-line">
                    <div className="pay-line__top">
                      <strong>{m?.name ?? l.method}</strong>
                      <button
                        type="button"
                        className="icon-btn icon-btn--ghost"
                        onClick={() => {
                          setLines((ls) => ls.filter((x) => x.id !== l.id));
                        }}
                        aria-label={`Remover ${m?.name ?? l.method}`}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                    <div className="pay-line__fields">
                      <label className="field">
                        <span>Valor</span>
                        <input
                          inputMode="decimal"
                          value={l.amount}
                          onChange={(e) => patch(l.id, { amount: e.target.value })}
                          aria-label={`Valor em ${m?.name ?? l.method}`}
                          aria-invalid={!lineCents(l)}
                        />
                      </label>
                      {m?.isCash && (
                        <label className="field">
                          <span>Recebido</span>
                          <input
                            inputMode="decimal"
                            value={l.received}
                            onChange={(e) => patch(l.id, { received: e.target.value })}
                            placeholder="para o troco"
                            aria-label="Dinheiro recebido"
                          />
                        </label>
                      )}
                      {m?.settlementDays === null && (
                        <label className="field">
                          <span>Recebe em</span>
                          <input type="date" value={l.dueDate} onChange={(e) => patch(l.id, { dueDate: e.target.value })} />
                        </label>
                      )}
                    </div>
                    {bill && whole && due > 0 && (
                      <div className="checkout__split">
                        <span className="checkout__split-title">Dividir igualmente</span>
                        <div className="checkout__split-row">
                          <Stepper
                            value={people}
                            label="pessoas"
                            min={Math.max(2, sharesPaid + 1)}
                            canAdd={people < 20}
                            onChange={(n) => setPeople(Math.min(20, Math.max(2, sharesPaid + 1, n)))}
                          />
                          <span className="small">
                            {people} pessoas
                            {sharesPaid > 0 && ` (${sharesPaid} já ${sharesPaid === 1 ? "pagou" : "pagaram"})`} ·{" "}
                            <strong>{money(shares[0])}</strong> {peopleLeft === 1 ? "para quem falta" : "cada"}
                            {shares[0] !== shares[peopleLeft - 1] && (
                              <small className="muted"> (algumas {money(shares[peopleLeft - 1])})</small>
                            )}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn--small"
                          disabled={busy}
                          onClick={() => {
                            patch(l.id, { amount: centsToInput(shares[0]), shareCents: shares[0] });
                          }}
                        >
                          Usar uma parte ({money(shares[0])}) no {m?.name ?? l.method}
                        </button>
                      </div>
                    )}
                    {c > 0 && (
                      <p className="pay-line__change">
                        <Banknote size={16} aria-hidden /> Troco: <strong>{money(c)}</strong>
                      </p>
                    )}
                    {m?.requiresCustomer && !customerName && (
                      <p className="field__error">Fiado precisa do nome do cliente na conta ou no pedido.</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <footer className="pos-panel__foot">
        <dl className="totals">
          <div>
            <dt>Lançado</dt>
            <dd>{money(sum)}</dd>
          </div>
          <div>
            <dt>{sum > due ? "Passou" : "Falta lançar"}</dt>
            <dd>{money(Math.abs(due - sum))}</dd>
          </div>
        </dl>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          className="btn btn--primary btn--block checkout__go"
          disabled={busy || "blocked" in action}
          onClick={() => "run" in action && void run(action.run)}
        >
          {busy ? "Aguarde…" : action.label}
        </button>
      </footer>

      {receipt !== null && (
        <Modal title="Pré-conta" onClose={() => setReceipt(null)}>
          <pre className="receipt">{receipt}</pre>
        </Modal>
      )}
    </aside>
  );
}

function finishMessage(base: string, change: number, reward: LoyaltyReward | null) {
  let m = base;
  if (change > 0) m += ` Troco: ${money(change)}.`;
  if (reward) m += ` Fidelidade: o cliente ganhou ${reward.productName}!`;
  return m;
}
