import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bike, ChevronRight, LayoutDashboard, LogIn, PauseCircle, Plus, ShoppingBag, ShoppingCart } from "lucide-react";
import { api } from "../api/client";
import type { OnlineOrder, OnlineSettings, Product, PublicMenuItem } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { MenuBrowser } from "../components/MenuBrowser";
import { ThemeToggle } from "../components/ThemeToggle";
import { PrivacyLink } from "./PrivacyNoticePage";
import { money } from "../lib/format";
import { addLine, lineKey, lineTotal, quantityOf, setQuantity, type Choice } from "./pos/cart";
import { ComboModal } from "./pos/ComboModal";
import { Stepper } from "./pos/Stepper";
import { MAX_PER_LINE, MAX_UNITS, forgetDevice, hasDeviceData, myOrders, pruneMyOrders, useOnlineCart } from "./online/online";
import { STATUS_LABEL } from "./online/TrackOrderPage";

/**
 * Página inicial: o cardápio aberto aos clientes, sem login. O cliente monta o carrinho e
 * finaliza o pedido de delivery ou retirada (/pedido). A equipe entra pelo link no topo.
 */
export function CatalogPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [items, setItems] = useState<PublicMenuItem[] | null>(null);
  const [settings, setSettings] = useState<OnlineSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [combo, setCombo] = useState<Product | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { cart, setCart, clearCart, byId } = useOnlineCart(items);
  const [recent, setRecent] = useState<OnlineOrder[]>([]);
  // Há algo deste cliente guardado no aparelho (dados lembrados ou links de pedidos)?
  const [stored, setStored] = useState(hasDeviceData);
  // Pôs algo no carrinho (que fica guardado): o botão "Esquecer" aparece.
  useEffect(() => {
    if (cart.length > 0) setStored(true);
  }, [cart.length]);

  const load = useCallback(() => {
    setError(null);
    api<PublicMenuItem[]>("/public/menu")
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar o cardápio"));
    api<OnlineSettings>("/public/online")
      .then(setSettings)
      .catch(() => setSettings(null));
  }, []);
  useEffect(load, [load]);

  // Pedidos que este aparelho fez nos últimos dias (para acompanhar).
  useEffect(() => {
    pruneMyOrders();
    const mine = myOrders().slice(-3).reverse();
    Promise.all(
      mine.map((o) =>
        api<OnlineOrder>(`/public/online/orders/${o.code}`)
          .then((v): OnlineOrder | null => ({ ...v, trackingCode: o.code }))
          .catch(() => null),
      ),
    )
      .then((list) => setRecent(list.filter((o): o is OnlineOrder => !!o && o.status !== "fechado" && o.status !== "recusado")))
      .catch(() => undefined);
  }, []);

  const open = !!settings?.active && (settings.deliveryEnabled || settings.pickupEnabled);
  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const total = cart.reduce((s, l) => s + lineTotal(l), 0);

  function stepSimple(p: Product, n: number) {
    const line = cart.find((l) => l.product.id === p.id && l.choices.length === 0 && !l.notes);
    if (line) setCart((c) => setQuantity(c, line.key, line.quantity + n));
    else if (n > 0) setCart((c) => addLine(c, p, n));
  }

  const modes = settings ? [settings.deliveryEnabled && "delivery", settings.pickupEnabled && "retirada"].filter(Boolean) : [];
  const intro = !settings
    ? "Massas feitas no forno, na hora."
    : open
      ? `Monte seu pedido e finalize aqui mesmo: ${modes.length === 2 ? "delivery ou retirada no balcão" : modes[0] === "delivery" ? "delivery" : "retirada no balcão"}. Paga na ${modes.length === 2 ? "entrega ou na retirada" : modes[0] === "delivery" ? "entrega" : "retirada"}.`
      : "Os pedidos pelo site estão pausados agora. Dá para ver o cardápio e pedir com o garçom ou no balcão.";

  return (
    <div className="public">
      <header className="topbar public__bar">
        <Link to="/" className="public__home" aria-label="Massa de Forno — cardápio">
          <Logo />
        </Link>
        <div className="topbar__actions">
          <ThemeToggle />
          {user ? (
            <Link to="/painel" className="btn btn--small">
              <LayoutDashboard size={16} aria-hidden /> Ir para o painel
            </Link>
          ) : (
            <Link to="/login" className="btn btn--small btn--ghost">
              <LogIn size={16} aria-hidden /> Área da equipe
            </Link>
          )}
        </div>
      </header>

      <main className="content public__content table-order">
        {settings && !open && (
          <p className="alert alert--row" role="status">
            <PauseCircle size={18} aria-hidden /> <span>Pedidos pelo site pausados no momento.</span>
          </p>
        )}
        {notice && (
          <p className="alert alert--row" role="status">
            <span>{notice}</span>
          </p>
        )}
        {(recent.length > 0 || stored) && (
          <section className="card my-orders" aria-label="Seus pedidos">
            <div className="my-orders__head">
              <h2>{recent.length > 0 ? "Seus pedidos" : "Seus dados neste aparelho"}</h2>
              <button
                type="button"
                className="btn btn--small btn--ghost"
                onClick={() => {
                  forgetDevice();
                  clearCart();
                  setRecent([]);
                  setStored(false);
                }}
              >
                Esquecer neste aparelho
              </button>
            </div>
            {recent.length === 0 && (
              <p className="muted small">Seus dados, o carrinho ou links de pedidos anteriores estão guardados neste aparelho.</p>
            )}
            <ul>
              {recent.map((o) => (
                <li key={o.id}>
                  <Link to={`/pedido/${o.trackingCode}`} className="my-orders__link">
                    <span className="my-orders__top">
                      <strong>
                        {o.type === "delivery" ? <Bike size={14} aria-hidden /> : <ShoppingBag size={14} aria-hidden />} Pedido #{o.id}
                      </strong>
                      <span className={`chip ${STATUS_LABEL(o).tone}`}>{STATUS_LABEL(o).label}</span>
                    </span>
                    <span className="muted small">
                      {money(o.totalCents)} · acompanhar <ChevronRight size={14} aria-hidden />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <MenuBrowser
          items={items}
          error={error}
          onRetry={load}
          title="Cardápio"
          intro={intro}
          inCart={open ? (p) => quantityOf(cart, p.id) : undefined}
          actions={
            open
              ? (p) => {
                  const product = byId.get(p.id)!;
                  if (p.kind === "combo") {
                    return (
                      <button type="button" className="btn btn--small btn--primary" disabled={count >= MAX_UNITS} onClick={() => setCombo(product)}>
                        <Plus size={14} aria-hidden /> Montar
                      </button>
                    );
                  }
                  const n = cart.find((l) => l.product.id === p.id && l.choices.length === 0 && !l.notes)?.quantity ?? 0;
                  return (
                    <Stepper value={n} label={p.name} canAdd={n < MAX_PER_LINE && count < MAX_UNITS} onChange={(v) => stepSimple(product, v - n)} />
                  );
                }
              : undefined
          }
        />
        <PrivacyLink />
      </main>

      {open && (
        <button type="button" className="order-bar" onClick={() => navigate("/pedido")} hidden={count === 0}>
          <span className="order-bar__count">
            <ShoppingCart size={18} aria-hidden /> {count}
          </span>
          <span>Finalizar pedido</span>
          <strong>{money(total)}</strong>
        </button>
      )}

      {combo && (
        <ComboModal
          product={combo}
          maxQuantity={Math.min(MAX_PER_LINE, MAX_UNITS - count)}
          notesMaxLength={140}
          onClose={() => setCombo(null)}
          onAdd={(quantity: number, choices: Choice[], comboNotes: string) => {
            const same = cart.find((l) => l.key === lineKey(combo.id, choices, comboNotes))?.quantity ?? 0;
            const n = Math.min(quantity, MAX_PER_LINE - same);
            if (n > 0) setCart((c) => addLine(c, combo, n, choices, comboNotes));
            setNotice(
              n < quantity
                ? `Cada item pode ir até ${MAX_PER_LINE} vezes no pedido: ${n > 0 ? `entraram só ${n}` : "não entrou mais nenhum"} deste combo.`
                : null,
            );
            setCombo(null);
          }}
        />
      )}
    </div>
  );
}
