import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Banknote, Bike, CheckCircle2, ShoppingBag, UtensilsCrossed, Wallet } from "lucide-react";
import { api } from "../../api/client";
import type { Bill, CashSession, Order, PaymentMethod } from "../../api/types";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import { money, since } from "../../lib/format";
import { isWaitingCustomerOrder } from "../../lib/orders";
import { useNow, usePolling } from "../../lib/usePolling";
import { CashBar } from "./CashBar";
import { CheckoutPanel, type Target } from "./CheckoutPanel";

interface Data {
  bills: Bill[];
  orders: Order[];
  cash: CashSession | null;
  methods: PaymentMethod[];
}

async function load(): Promise<Data> {
  const [bills, orders, cash, methods] = await Promise.all([
    api<Bill[]>("/bills", { query: { status: "aberta" } }),
    api<Order[]>("/orders", { query: { status: "ativos" } }),
    api<CashSession | null>("/cash/current"),
    api<PaymentMethod[]>("/payment-methods"),
  ]);
  return {
    bills: bills.sort((a, b) => a.tableNumber - b.tableNumber),
    // Mesa é paga pela conta da mesa; aqui só balcão e delivery.
    orders: orders.filter((o) => o.type !== "mesa").sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    cash,
    methods: methods.filter((m) => m.active),
  };
}

type Selected = { kind: "bill" | "order"; id: number } | null;

/** Caixa: recebe a conta das mesas e os pedidos de balcão/delivery. */
export function CheckoutPage() {
  const { user } = useAuth();
  const { data, error, refresh } = usePolling(load, 15_000);
  const now = useNow(30_000);
  // Vindo da tela de Mesas ("Receber"): /caixa?conta=<id> já abre a conta;
  // vindo de Pedidos > Acompanhar ("Cobrar no caixa"): /caixa?pedido=<id> abre o pedido.
  const [params] = useSearchParams();
  const [selected, setSelected] = useState<Selected>(() => {
    const conta = Number(params.get("conta"));
    if (Number.isInteger(conta) && conta > 0) return { kind: "bill", id: conta };
    const pedido = Number(params.get("pedido"));
    return Number.isInteger(pedido) && pedido > 0 ? { kind: "order", id: pedido } : null;
  });
  const [done, setDone] = useState<string | null>(null);

  const target: Target | null = (() => {
    if (!data || !selected) return null;
    if (selected.kind === "bill") {
      const bill = data.bills.find((b) => b.id === selected.id);
      return bill ? { kind: "bill", bill } : null;
    }
    const order = data.orders.find((o) => o.id === selected.id);
    return order ? { kind: "order", order } : null;
  })();

  const select = (s: Selected) => {
    setSelected(s);
    setDone(null);
  };
  const onDone = useCallback(
    (message: string) => {
      setSelected(null);
      setDone(message);
      void refresh();
    },
    [refresh],
  );

  const cashOpen = data?.cash?.status === "aberto";

  return (
    <div className={`pos checkout-page ${target ? "pos--panel-open" : ""}`}>
      <div className="pos__main">
        <header className="page__head">
          <h1>
            <Banknote size={24} aria-hidden /> Caixa
          </h1>
        </header>

        {data && <CashBar cash={data.cash} onChanged={refresh} />}

        {done && (
          <p className="alert alert--ok alert--row" role="status">
            <CheckCircle2 size={18} aria-hidden />
            <span>{done}</span>
          </p>
        )}
        {error && <p className="alert">{error}</p>}

        <section className="card list-card">
          <header className="list-card__head">
            <h2>
              <UtensilsCrossed size={18} aria-hidden /> Mesas com conta aberta
            </h2>
            <span className="muted small">{data ? data.bills.length : "…"}</span>
          </header>
          {!data ? (
            <div className="skeleton skeleton--list" />
          ) : data.bills.length === 0 ? (
            <p className="empty">Nenhuma mesa com conta aberta.</p>
          ) : (
            <ul className="pay-list">
              {data.bills.map((b) => {
                const nums = b.tables.map((t) => t.number).join("+");
                const n = b.orders.filter((o) => o.status !== "cancelado").length;
                return (
                  <li key={b.id}>
                    <button
                      type="button"
                      className="queue-row pay-row"
                      aria-pressed={selected?.kind === "bill" && selected.id === b.id}
                      onClick={() => select({ kind: "bill", id: b.id })}
                    >
                      <span className="code">M{nums}</span>
                      <span className="row__main">
                        <strong>{b.customerName ?? `Mesa ${nums}`}</strong>
                        <small>
                          {n} {n === 1 ? "pedido" : "pedidos"} · aberta {since(b.openedAt, now)}
                          {b.totals.paidCents > 0 && ` · já pago ${money(b.totals.paidCents)}`}
                        </small>
                      </span>
                      {b.pendingOrderIds.length > 0 && (
                        <span className="chip chip--warn">{b.orders.some(isWaitingCustomerOrder) ? "a confirmar" : "em andamento"}</span>
                      )}
                      <strong className="pay-row__amount">{money(b.totals.remainingCents)}</strong>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="card list-card">
          <header className="list-card__head">
            <h2>
              <ShoppingBag size={18} aria-hidden /> Balcão e delivery a receber
            </h2>
            <span className="muted small">{data ? data.orders.length : "…"}</span>
          </header>
          {!data ? (
            <div className="skeleton skeleton--list" />
          ) : data.orders.length === 0 ? (
            <p className="empty">Nenhum pedido de balcão ou delivery esperando pagamento.</p>
          ) : (
            <ul className="pay-list">
              {data.orders.map((o) => {
                const Icon = o.type === "delivery" ? Bike : ShoppingBag;
                return (
                  <li key={o.id}>
                    <button
                      type="button"
                      className="queue-row pay-row"
                      aria-pressed={selected?.kind === "order" && selected.id === o.id}
                      onClick={() => select({ kind: "order", id: o.id })}
                    >
                      <span className={`code code--${o.type}`}>
                        {o.type === "delivery" ? "D" : "B"}
                        {o.id}
                      </span>
                      <span className="row__main">
                        <strong>{o.customerName ?? (o.type === "delivery" ? "Delivery" : "Balcão")}</strong>
                        <small>
                          <Icon size={12} aria-hidden /> Pedido #{o.id} · {since(o.createdAt, now)}
                        </small>
                      </span>
                      {isWaitingCustomerOrder(o) && <span className="chip chip--warn">a confirmar</span>}
                      <strong className="pay-row__amount">{money(o.totals.totalCents)}</strong>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <div className="pos__panel">
        {target && data ? (
          <CheckoutPanel
            key={`${target.kind}-${target.kind === "bill" ? target.bill.id : target.order.id}`}
            target={target}
            methods={data.methods}
            cashOpen={cashOpen}
            canDiscount={can(user, ADMIN)}
            onChanged={async () => void (await refresh())}
            onDone={onDone}
            onClose={() => setSelected(null)}
          />
        ) : (
          <aside className="card pos-panel checkout-empty">
            <Wallet size={32} aria-hidden />
            <p>Escolha uma mesa ou um pedido para receber.</p>
          </aside>
        )}
      </div>
      {target && <div className="sheet-backdrop" onClick={() => setSelected(null)} />}
    </div>
  );
}
