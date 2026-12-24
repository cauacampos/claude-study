import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { CheckCircle2, Clock, Plus, Send, ShoppingCart, Trash2 } from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import type { CustomerOrder, CustomerOrderStatus, Product, PublicMenuItem } from "../api/types";
import { Logo } from "../components/Logo";
import { MenuBrowser } from "../components/MenuBrowser";
import { Modal } from "../components/Modal";
import { ThemeToggle } from "../components/ThemeToggle";
import { PrivacyLink } from "./PrivacyNoticePage";
import { money } from "../lib/format";
import { usePolling } from "../lib/usePolling";
import { addLine, choicesLabel, lineKey, lineTotal, quantityOf, setQuantity, type CartLine, type Choice } from "./pos/cart";
import { ComboModal } from "./pos/ComboModal";
import { Stepper } from "./pos/Stepper";
import { asProduct } from "./online/online";

const STATUS: Record<CustomerOrderStatus, { label: string; tone: string }> = {
  aguardando: { label: "Esperando o garçom", tone: "chip--warn" },
  na_cozinha: { label: "Na cozinha", tone: "chip--info" },
  pronto: { label: "Pronto", tone: "chip--ok" },
  entregue: { label: "Entregue", tone: "chip--ok" },
  fechado: { label: "Pago", tone: "" },
  recusado: { label: "Recusado", tone: "chip--danger" },
};

/** Limites do pedido pelo QR (os mesmos da API). */
const MAX_PER_LINE = 20;
const MAX_UNITS = 30;

/** Nome digitado no último pedido, lembrado só no celular do próprio cliente. */
const NAME_KEY = "mdf.mesa.nome";

/** Pedidos de mais de 12 h (outra visita) não aparecem mais em "Seus pedidos". */
const KEEP_MS = 12 * 60 * 60 * 1000;

/** Ids dos pedidos que este celular fez nesta mesa (para acompanhar). */
function useMyOrders(token: string) {
  const key = `mdf.mesa.${token}`;
  const [ids, setIds] = useState<number[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)).slice(-20) : [];
    } catch {
      return [];
    }
  });
  const save = useCallback(
    (next: number[]) => {
      setIds(next);
      localStorage.setItem(key, JSON.stringify(next.slice(-20)));
    },
    [key],
  );
  return [ids, save] as const;
}

/** Página do QR code da mesa: o cliente vê o cardápio, monta o pedido e envia (sem login). */
export function TableOrderPage() {
  const token = useParams().token ?? "";
  const [table, setTable] = useState<{ number: number } | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [tableError, setTableError] = useState<string | null>(null);
  const [items, setItems] = useState<PublicMenuItem[] | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [combo, setCombo] = useState<Product | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [myIds, setMyIds] = useMyOrders(token);

  // Aparelho da equipe (login aberto) atende várias mesas: não lembra o nome de um cliente para o
  // próximo. Enquanto não dá para saber se há login, também não lê nem guarda.
  const { user, loading: checkingLogin, restoreError } = useAuth();
  const remembersName = !checkingLogin && !restoreError && !user;
  useEffect(() => {
    if (remembersName) setName((n) => n || (localStorage.getItem(NAME_KEY) ?? ""));
  }, [remembersName]);
  // Nome que tenha ficado neste aparelho antes do login não volta depois que a equipe sair.
  useEffect(() => {
    if (user) localStorage.removeItem(NAME_KEY);
  }, [user]);

  const load = useCallback(() => {
    setMenuError(null);
    setTableError(null);
    api<{ number: number }>(`/public/tables/${encodeURIComponent(token)}`)
      .then(setTable)
      .catch((e) => {
        // Só o 404 é "QR inválido"; rede instável ou erro no servidor dá para tentar de novo.
        if (e instanceof ApiError && e.status === 404) {
          setInvalid("Este QR code não é válido ou a mesa está fora de uso. Chame o garçom, por favor.");
        } else {
          setTableError(e instanceof Error ? e.message : "Não foi possível abrir a mesa");
        }
      });
    api<PublicMenuItem[]>("/public/menu")
      .then(setItems)
      .catch((e) => setMenuError(e instanceof Error ? e.message : "Não foi possível carregar o cardápio"));
  }, [token]);
  useEffect(load, [load]);

  // Acompanhar os pedidos feitos (a cada 15 s).
  const idsKey = myIds.join(",");
  const loadOrders = useCallback(
    () =>
      idsKey
        ? api<CustomerOrder[]>(`/public/tables/${encodeURIComponent(token)}/orders`, { query: { ids: idsKey } })
        : Promise.resolve([] as CustomerOrder[]),
    [token, idsKey],
  );
  const { data: orders, refresh: refreshOrders } = usePolling(loadOrders, 15_000);
  useEffect(() => {
    void refreshOrders();
  }, [idsKey, refreshOrders]);
  const recent = (orders ?? []).filter(
    (o) => o.status !== "fechado" && Date.now() - new Date(o.createdAt).getTime() < KEEP_MS,
  );

  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const total = cart.reduce((s, l) => s + lineTotal(l), 0);
  const byId = useMemo(() => new Map((items ?? []).map((p) => [p.id, asProduct(p)])), [items]);

  function stepSimple(p: Product, n: number) {
    const line = cart.find((l) => l.product.id === p.id);
    if (line) setCart((c) => setQuantity(c, line.key, line.quantity + n));
    else if (n > 0) setCart((c) => addLine(c, p, n));
  }

  async function submit() {
    setSending(true);
    setError(null);
    try {
      const order = await api<CustomerOrder>(`/public/tables/${encodeURIComponent(token)}/orders`, {
        method: "POST",
        body: {
          customerName: name.trim() || undefined,
          notes: notes.trim() || undefined,
          items: cart.map((l) => ({
            productId: l.product.id,
            quantity: l.quantity,
            notes: l.notes || undefined,
            choices: l.choices.length ? l.choices : undefined,
          })),
        },
      });
      // Nome vazio não fica guardado (nada a lembrar).
      if (!remembersName) setName("");
      else if (name.trim()) localStorage.setItem(NAME_KEY, name.trim());
      else localStorage.removeItem(NAME_KEY);
      setMyIds([...myIds, order.id]);
      setCart([]);
      setNotes("");
      setCartOpen(false);
      setDone(`Pedido #${order.id} enviado! O garçom vai confirmar e mandar para a cozinha.`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível enviar o pedido");
    } finally {
      setSending(false);
    }
  }

  if (invalid) {
    return (
      <div className="splash splash--error" role="alert">
        <Logo large />
        <p>{invalid}</p>
      </div>
    );
  }

  return (
    <div className="public">
      <header className="topbar public__bar">
        <Logo />
        {table && <span className="chip chip--table">Mesa {table.number}</span>}
        <div className="topbar__actions">
          <ThemeToggle />
        </div>
      </header>

      <main className="content public__content table-order">
        {user && (
          <p className="alert" role="note">
            Login da equipe aberto: anote você o pedido e <strong>não entregue este aparelho ao cliente</strong>.
          </p>
        )}
        {tableError && (
          <div className="alert public__error" role="alert">
            <p>{tableError}</p>
            <button type="button" className="btn btn--small" onClick={load}>
              Tentar de novo
            </button>
          </div>
        )}
        {done && (
          <p className="alert alert--ok" role="status">
            <CheckCircle2 size={18} aria-hidden /> <span>{done}</span>
          </p>
        )}

        {recent.length > 0 && (
          <section className="card my-orders" aria-label="Seus pedidos">
            <h2>Seus pedidos</h2>
            <ul>
              {recent.map((o) => (
                <li key={o.id}>
                  <div className="my-orders__top">
                    <strong>Pedido #{o.id}</strong>
                    <span className={`chip ${STATUS[o.status].tone}`}>
                      {o.status === "aguardando" && <Clock size={12} aria-hidden />} {STATUS[o.status].label}
                    </span>
                  </div>
                  <span className="muted small">
                    {o.items.map((i) => `${i.quantity}× ${i.name}${i.choices.length ? ` (${i.choices.join(", ")})` : ""}`).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <MenuBrowser
          items={items}
          error={menuError}
          onRetry={load}
          title={table ? `Mesa ${table.number}` : "Cardápio"}
          intro="Escolha os pratos e envie o pedido. O garçom confere e manda para a cozinha; a conta é paga no fim, no caixa."
          inCart={(p) => quantityOf(cart, p.id)}
          actions={(p) => {
            const product = byId.get(p.id)!;
            if (p.kind === "combo") {
              return (
                <button type="button" className="btn btn--small btn--primary" disabled={count >= MAX_UNITS} onClick={() => setCombo(product)}>
                  <Plus size={14} aria-hidden /> Montar
                </button>
              );
            }
            const n = quantityOf(cart, p.id);
            return (
              <Stepper
                value={n}
                label={p.name}
                canAdd={n < MAX_PER_LINE && count < MAX_UNITS}
                onChange={(v) => stepSimple(product, v - n)}
              />
            );
          }}
        />
        <PrivacyLink newTab className="privacy-link--table" />
      </main>

      <button type="button" className="order-bar" onClick={() => setCartOpen(true)} hidden={count === 0 || cartOpen}>
        <span className="order-bar__count">
          <ShoppingCart size={18} aria-hidden /> {count}
        </span>
        <span>Ver meu pedido</span>
        <strong>{money(total)}</strong>
      </button>

      {combo && (
        <ComboModal
          product={combo}
          maxQuantity={Math.min(MAX_PER_LINE, MAX_UNITS - count)}
          notesMaxLength={140}
          onClose={() => setCombo(null)}
          onAdd={(quantity: number, choices: Choice[], comboNotes: string) => {
            // O mesmo combo com as mesmas escolhas soma na mesma linha: não passa de 20.
            const same = cart.find((l) => l.key === lineKey(combo.id, choices, comboNotes))?.quantity ?? 0;
            const n = Math.min(quantity, MAX_PER_LINE - same);
            if (n > 0) setCart((c) => addLine(c, combo, n, choices, comboNotes));
            setDone(
              n < quantity
                ? `Cada item pode ir até ${MAX_PER_LINE} vezes no pedido: ${n > 0 ? `entraram só ${n}` : "não entrou mais nenhum"} deste combo.`
                : null,
            );
            setCombo(null);
          }}
        />
      )}

      {cartOpen && (
        <Modal title="Seu pedido" onClose={() => setCartOpen(false)}>
          <div className="form">
            {cart.length === 0 ? (
              <p className="empty">Seu pedido está vazio.</p>
            ) : (
              <ul className="cart-lines">
                {cart.map((l) => (
                  <li key={l.key} className="cart-line">
                    <div className="cart-line__info">
                      <strong>{l.product.name}</strong>
                      {l.choices.length > 0 && <small className="muted">{choicesLabel(l)}</small>}
                      {l.notes && <small className="muted">Obs.: {l.notes}</small>}
                      <span className="small">{money(lineTotal(l))}</span>
                    </div>
                    <Stepper
                      value={l.quantity}
                      label={l.product.name}
                      canAdd={l.quantity < MAX_PER_LINE && count < MAX_UNITS}
                      onChange={(n) => setCart((c) => setQuantity(c, l.key, Math.min(n, MAX_PER_LINE)))}
                    />
                    <button
                      type="button"
                      className="icon-btn icon-btn--ghost"
                      aria-label={`Tirar ${l.product.name}`}
                      onClick={() => setCart((c) => setQuantity(c, l.key, 0))}
                    >
                      <Trash2 size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label className="field">
              <span>Seu nome (opcional)</span>
              <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Para o garçom saber de quem é" />
            </label>
            <label className="field">
              <span>Observação (opcional)</span>
              <input value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} placeholder="ex.: trazer as bebidas primeiro" />
            </label>
            <dl className="totals">
              <div className="totals__total">
                <dt>Total do pedido</dt>
                <dd>{money(total)}</dd>
              </div>
            </dl>
            <p className="muted small">A taxa de serviço, se houver, entra na conta da mesa.</p>
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button type="button" className="btn btn--primary btn--block" disabled={sending || cart.length === 0} onClick={submit}>
              <Send size={18} aria-hidden /> {sending ? "Enviando…" : `Enviar pedido · ${money(total)}`}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
