import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  CheckCircle2,
  Layers,
  Plus,
  Search,
  ShoppingCart,
} from "lucide-react";
import { api } from "../../api/client";
import type { Order, Product, RestaurantTable } from "../../api/types";
import { money, since } from "../../lib/format";
import { orderStatusLabel } from "../../lib/orders";
import { useNow, usePolling } from "../../lib/usePolling";
import { itemCount, orderCode, STATUS_TONE } from "../dashboard-data";
import { addLine, MAX_LINE_QUANTITY, parseMoney, quantityOf, setNotes, setQuantity, lineTotal, type CartLine, type Choice } from "./cart";
import { ComboModal } from "./ComboModal";
import { CustomerOrdersInbox } from "./CustomerOrdersInbox";
import { emptyForm, OrderPanel, type OrderForm } from "./OrderPanel";
import { Stepper } from "./Stepper";
import { categoryIcon, categoryLabel as label } from "../../lib/menu";

const ALL = "__todos";


/** PDV: monta e envia pedidos de mesa, balcão e delivery. */
export function PosPage() {
  const now = useNow(30_000);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [category, setCategory] = useState(ALL);
  const [q, setQ] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  // Vindo da tela de Mesas ("Lançar pedido"): /pedidos?mesa=<id> já escolhe a mesa.
  const [params] = useSearchParams();
  const [form, setForm] = useState<OrderForm>(() => {
    const mesa = Number(params.get("mesa"));
    return Number.isInteger(mesa) && mesa > 0 ? { ...emptyForm("mesa"), tableId: mesa } : emptyForm();
  });
  const [combo, setCombo] = useState<Product | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => {
    api<Product[]>("/products")
      .then(setProducts)
      .catch((e) => setLoadError(e.message));
  }, []);

  const live = usePolling(
    useCallback(async () => {
      const [orders, tables] = await Promise.all([
        api<Order[]>("/orders", { query: { status: "ativos" } }),
        api<RestaurantTable[]>("/tables"),
      ]);
      return { orders, tables };
    }, []),
    15_000,
  );
  const tables = useMemo(
    () => [...(live.data?.tables ?? [])].sort((a, b) => a.number - b.number),
    [live.data?.tables],
  );

  const categories = useMemo(() => [...new Set((products ?? []).map((p) => p.category))], [products]);
  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (products ?? []).filter(
      (p) =>
        (category === ALL || p.category === category) &&
        (!term || `${p.name} ${p.description ?? ""}`.toLowerCase().includes(term)),
    );
  }, [products, category, q]);

  const deliveryFeeCents = parseMoney(form.deliveryFee);
  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const subtotal = cart.reduce((s, l) => s + lineTotal(l), 0);

  function add(p: Product, quantity = 1, choices: Choice[] = [], notes = "") {
    setCart((c) => addLine(c, p, quantity, choices, notes));
    setDone(null);
    setError(null);
  }

  /** −/+ do card de um produto simples mexe na linha sem observação. */
  function stepSimple(p: Product, n: number) {
    const plain = cart.find((l) => l.product.id === p.id && !l.notes);
    if (plain) setCart((c) => setQuantity(c, plain.key, plain.quantity + n));
    else if (n > 0) add(p);
    else {
      const any = cart.find((l) => l.product.id === p.id);
      if (any) setCart((c) => setQuantity(c, any.key, any.quantity - 1));
    }
  }

  // O PDV sempre envia à cozinha: ainda não há tela para enviar depois um pedido
  // guardado, e um pedido parado impediria fechar a conta da mesa.
  async function submit() {
    setSending(true);
    setError(null);
    try {
      const body = {
        type: form.type,
        tableId: form.type === "mesa" ? form.tableId : undefined,
        customerId: form.customerId ?? undefined,
        customerName: form.customerName.trim() || undefined,
        customerPhone: form.type === "delivery" ? form.customerPhone.trim() || undefined : undefined,
        deliveryAddress: form.type === "delivery" ? form.deliveryAddress.trim() || undefined : undefined,
        deliveryFeeCents: form.type === "delivery" && deliveryFeeCents ? deliveryFeeCents : undefined,
        notes: form.notes.trim() || undefined,
        send: true,
        items: cart.map((l) => ({
          productId: l.product.id,
          quantity: l.quantity,
          notes: l.notes || undefined,
          choices: l.choices,
        })),
      };
      const order = await api<Order>("/orders", { method: "POST", body });
      const where =
        order.type === "mesa"
          ? `Mesa ${tables.find((t) => t.id === order.tableId)?.number ?? ""}`
          : order.type === "balcao"
            ? "Balcão"
            : "Delivery";
      setDone(`Pedido #${order.id} (${where}) enviado para a cozinha.`);
      setCart([]);
      setForm(emptyForm(form.type));
      setPanelOpen(false);
      void live.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível criar o pedido");
    } finally {
      setSending(false);
    }
  }

  const panel = (
    <OrderPanel
      form={form}
      setForm={setForm}
      cart={cart}
      tables={tables}
      deliveryFeeCents={deliveryFeeCents}
      onQuantity={(key, n) => setCart((c) => setQuantity(c, key, n))}
      onNotes={(key, n) => setCart((c) => setNotes(c, key, n))}
      onClear={() => setCart([])}
      onSubmit={submit}
      sending={sending}
      error={error}
      onClose={() => setPanelOpen(false)}
    />
  );

  return (
    <div className={`pos ${panelOpen ? "pos--panel-open" : ""}`}>
      <div className="pos__main">
        <CustomerOrdersInbox
          orders={live.data?.orders ?? null}
          tables={tables}
          now={now}
          onChanged={async (message) => {
            setDone(message);
            await live.refresh();
          }}
        />
        <ActiveOrders orders={live.data?.orders ?? null} tables={tables} now={now} />

        {done && (
          <p className="alert alert--ok alert--row" role="status">
            <CheckCircle2 size={18} aria-hidden />
            <span>{done}</span>
          </p>
        )}

        <section className="pos-menu">
          <header className="pos-menu__head">
            <h2>Cardápio</h2>
            <label className="search pos-menu__search">
              <Search size={16} aria-hidden />
              <input
                type="search"
                placeholder="Buscar prato ou bebida"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Buscar no cardápio"
              />
            </label>
          </header>
          <div className="chips-scroll" role="tablist" aria-label="Categorias">
            {[ALL, ...categories].map((c) => {
              const n = (products ?? []).filter((p) => c === ALL || p.category === c).length;
              const Icon = c === ALL ? Layers : categoryIcon(c, "simples");
              return (
                <button
                  key={c}
                  role="tab"
                  aria-selected={category === c}
                  className="cat-tab"
                  onClick={() => setCategory(c)}
                >
                  <Icon size={16} aria-hidden />
                  {c === ALL ? "Todos" : label(c)}
                  <span className="tab__count">{n}</span>
                </button>
              );
            })}
          </div>

          {loadError && <p className="alert">{loadError}</p>}
          {!products ? (
            <div className="product-grid">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="card skeleton skeleton--product" />
              ))}
            </div>
          ) : visible.length === 0 ? (
            <p className="empty">Nada encontrado no cardápio.</p>
          ) : (
            <div className="product-grid">
              {visible.map((p) => {
                const Icon = categoryIcon(p.category, p.kind);
                const inCart = quantityOf(cart, p.id);
                return (
                  <article key={p.id} className={`card product ${inCart ? "product--in" : ""}`}>
                    <button
                      type="button"
                      className="product__body"
                      onClick={() => (p.kind === "combo" ? setCombo(p) : stepSimple(p, 1))}
                      aria-label={`Adicionar ${p.name}`}
                    >
                      <span className="product__icon" aria-hidden>
                        <Icon size={26} />
                        {inCart > 0 && <span className="product__badge">{inCart}</span>}
                      </span>
                      <span className="product__category">{label(p.category)}</span>
                      <strong className="product__name">{p.name}</strong>
                      <span className="product__desc">
                        {p.description ??
                          (p.kind === "combo"
                            ? p.comboGroups.map((g) => g.name).join(" + ")
                            : "")}
                      </span>
                    </button>
                    <footer className="product__foot">
                      <span className="product__price">{money(p.priceCents)}</span>
                      {p.kind === "combo" ? (
                        <button type="button" className="btn btn--small btn--primary" onClick={() => setCombo(p)}>
                          <Plus size={14} aria-hidden /> Montar
                        </button>
                      ) : (
                        <Stepper value={inCart} label={p.name} onChange={(n) => stepSimple(p, n - inCart)} />
                      )}
                    </footer>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <div className="pos__panel">{panel}</div>
      {panelOpen && <div className="sheet-backdrop" onClick={() => setPanelOpen(false)} />}

      {/* Celular/tablet: barra fixa com o resumo; abre o pedido por cima. */}
      <button type="button" className="pos-bar" onClick={() => setPanelOpen(true)} hidden={panelOpen}>
        <span className="pos-bar__count">
          <ShoppingCart size={18} aria-hidden /> {count}
        </span>
        <span>{count ? "Ver pedido" : "Pedido vazio"}</span>
        <strong>{money(subtotal)}</strong>
      </button>

      {combo && (
        <ComboModal
          product={combo}
          maxQuantity={MAX_LINE_QUANTITY}
          notesMaxLength={200}
          onClose={() => setCombo(null)}
          onAdd={(quantity, choices, notes) => {
            add(combo, quantity, choices, notes);
            setCombo(null);
          }}
        />
      )}
    </div>
  );
}

/** Faixa de cima: pedidos ativos (como a "Order List" do layout). */
function ActiveOrders({ orders, tables, now }: { orders: Order[] | null; tables: RestaurantTable[]; now: Date }) {
  const numberOf = new Map(tables.map((t) => [t.id, t.number]));
  const list = [...(orders ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <section className="active-orders" aria-label="Pedidos em aberto">
      <header className="pos-menu__head">
        <h2>
          Pedidos em aberto <span className="muted">({orders?.length ?? "…"})</span>
        </h2>
      </header>
      {orders && list.length === 0 ? (
        <p className="empty empty--small">Nenhum pedido em aberto agora.</p>
      ) : (
        <ul className="active-orders__list">
          {!orders
            ? [0, 1, 2].map((i) => <li key={i} className="card skeleton skeleton--order" />)
            : list.map((o) => {
                const n = o.tableId ? numberOf.get(o.tableId) : undefined;
                return (
                  <li key={o.id} className="card order-card">
                    <div className="order-card__top">
                      <span className={`code code--${o.type}`}>{orderCode(o, n)}</span>
                      <span className="row__main">
                        <strong>
                          {o.customerName ?? (o.type === "mesa" ? `Mesa ${n ?? "?"}` : `Pedido #${o.id}`)}
                        </strong>
                        <small>
                          #{o.id} · {itemCount(o)} {itemCount(o) === 1 ? "item" : "itens"} · {since(o.createdAt, now)}
                        </small>
                      </span>
                    </div>
                    <div className="order-card__foot">
                      <span className={`chip chip--${STATUS_TONE[o.status] ?? "neutral"}`}>
                        {orderStatusLabel(o)}
                      </span>
                      <strong>{money(o.totals.totalCents)}</strong>
                    </div>
                  </li>
                );
              })}
        </ul>
      )}
    </section>
  );
}
