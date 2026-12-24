import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Banknote,
  Bike,
  ChevronDown,
  CreditCard,
  QrCode,
  Send,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Ticket,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { api } from "../../api/client";
import type { OnlineOrder, OnlineQuote, OnlineSettings, PaymentPreference, PublicMenuItem } from "../../api/types";
import { money } from "../../lib/format";
import { choicesLabel, lineTotal, parseMoney, setQuantity } from "../pos/cart";
import { Stepper } from "../pos/Stepper";
import { MAX_PER_LINE, MAX_UNITS, PAYMENT_LABEL, rememberOrder, saveContact, savedContact, useOnlineCart } from "./online";

type Mode = "delivery" | "retirada";
const TIPS = [0, 200, 500] as const;
const PAY_ICON: Record<PaymentPreference, typeof QrCode> = { pix: QrCode, dinheiro: Banknote, cartao: CreditCard };

/**
 * Finalização do pedido online (sem login): como receber, dados para contato/entrega, gorjeta,
 * cupom e como vai pagar na entrega/retirada. Inspirada no layout do usuário: cartões
 * empilhados e o botão de enviar fixo embaixo com o total.
 */
export function OnlineCheckoutPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<PublicMenuItem[] | null>(null);
  const [settings, setSettings] = useState<OnlineSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { cart, setCart, loaded } = useOnlineCart(items);
  const saved = useMemo(savedContact, []);

  const [mode, setMode] = useState<Mode | null>(null);
  const [showItems, setShowItems] = useState(false);
  const [name, setName] = useState(saved?.name ?? "");
  const [phone, setPhone] = useState(saved?.phone ?? "");
  const [address, setAddress] = useState(saved?.address ?? "");
  const [addressNotes, setAddressNotes] = useState(saved?.addressNotes ?? "");
  const [remember, setRemember] = useState(!!saved);
  const [notes, setNotes] = useState("");
  const [tip, setTip] = useState(0);
  const [tipOther, setTipOther] = useState("");
  const [otherTip, setOtherTip] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<string | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [pay, setPay] = useState<PaymentPreference | null>(null);
  const [changeFor, setChangeFor] = useState("");
  const [quote, setQuote] = useState<OnlineQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api<PublicMenuItem[]>("/public/menu"), api<OnlineSettings>("/public/online")])
      .then(([m, s]) => {
        setItems(m);
        setSettings(s);
        setMode((cur) => cur ?? (s.deliveryEnabled ? "delivery" : s.pickupEnabled ? "retirada" : null));
      })
      .catch((e) => setLoadError(e instanceof Error ? e.message : "Não foi possível carregar"));
  }, []);

  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const itemsTotal = cart.reduce((s, l) => s + lineTotal(l), 0);
  const tipCents = otherTip ? (parseMoney(tipOther) ?? 0) : tip;
  const body = useMemo(
    () => ({
      items: cart.map((l) => ({
        productId: l.product.id,
        quantity: l.quantity,
        notes: l.notes || undefined,
        choices: l.choices.length ? l.choices : undefined,
      })),
      tipCents,
      couponCode: coupon ?? undefined,
    }),
    [cart, tipCents, coupon],
  );

  // Orçamento na API (taxa, cupom, mínimo): os valores que valem são os dela.
  useEffect(() => {
    if (!mode || !cart.length) {
      setQuote(null);
      return;
    }
    // Resposta de uma cotação antiga (mudou o carrinho, a gorjeta ou o tipo no meio) é ignorada.
    let stale = false;
    const t = setTimeout(() => {
      api<OnlineQuote>("/public/online/quote", { method: "POST", body: { ...body, type: mode } })
        .then((q) => {
          if (stale) return;
          setQuote(q);
          setQuoteError(null);
        })
        .catch((e: unknown) => {
          if (stale) return;
          const msg = e instanceof Error ? e.message : "Não foi possível calcular o total";
          setQuote(null);
          if (coupon && /cupom/i.test(msg)) {
            setCoupon(null);
            setCouponError(msg);
          } else setQuoteError(msg);
        });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [body, mode, cart.length, coupon]);

  async function applyCoupon() {
    const code = couponInput.trim();
    if (!code || !mode) return;
    setCouponError(null);
    try {
      const q = await api<OnlineQuote>("/public/online/quote", { method: "POST", body: { ...body, couponCode: code, type: mode } });
      setCoupon(code);
      setQuote(q);
    } catch (e) {
      setCouponError(e instanceof Error ? e.message : "Cupom inválido");
    }
  }

  function check(): string | null {
    if (!mode) return "Escolha como quer receber.";
    if (name.trim().length < 2) return "Informe seu nome.";
    if (phone.replace(/\D/g, "").length < 10) return "Informe um telefone com DDD.";
    if (mode === "delivery" && address.trim().length < 5) return "Informe o endereço de entrega.";
    if (!pay) return "Escolha como vai pagar.";
    if (otherTip && parseMoney(tipOther) === null) return "Gorjeta inválida.";
    if (pay === "dinheiro" && changeFor.trim()) {
      const c = parseMoney(changeFor);
      if (!c) return "Troco: informe um valor válido.";
      if (quote && c < quote.totalCents) return `O troco precisa ser para um valor a partir de ${money(quote.totalCents)}.`;
    }
    return null;
  }

  async function submit() {
    const problem = check();
    if (problem) return setError(problem);
    setSending(true);
    setError(null);
    try {
      const change = pay === "dinheiro" && changeFor.trim() ? (parseMoney(changeFor) ?? undefined) : undefined;
      const order = await api<OnlineOrder & { trackingCode: string }>("/public/online/orders", {
        method: "POST",
        body: {
          ...body,
          type: mode,
          customerName: name.trim(),
          customerPhone: phone.trim(),
          ...(mode === "delivery" ? { address: address.trim(), addressNotes: addressNotes.trim() || undefined } : {}),
          notes: notes.trim() || undefined,
          paymentPreference: pay,
          ...(change ? { changeForCents: change } : {}),
        },
      });
      saveContact(remember ? { name: name.trim(), phone: phone.trim(), address: address.trim(), addressNotes: addressNotes.trim() } : null);
      rememberOrder({ code: order.trackingCode, id: order.id, at: Date.now() });
      setCart(() => []);
      navigate(`/pedido/${order.trackingCode}`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível enviar o pedido");
      setSending(false);
    }
  }

  const total = quote?.totalCents ?? itemsTotal + tipCents + (mode === "delivery" ? (settings?.deliveryFeeCents ?? 0) : 0);
  const open = !!settings?.active && (settings.deliveryEnabled || settings.pickupEnabled);
  const where = mode === "delivery" ? "entrega" : "retirada";

  return (
    <div className="public checkout-online">
      <header className="checkout-online__bar">
        <Link to="/" className="icon-btn icon-btn--ghost" aria-label="Voltar ao cardápio">
          <ArrowLeft size={20} />
        </Link>
        <strong>Falta só um passo!</strong>
        <Link to="/" className="icon-btn icon-btn--ghost" aria-label="Fechar e voltar ao cardápio">
          <X size={20} />
        </Link>
      </header>

      <main className="content checkout-online__content">
        {loadError ? (
          <p className="alert" role="alert">
            {loadError}
          </p>
        ) : !settings || !loaded ? (
          <div className="skeleton skeleton--list" />
        ) : !open ? (
          <p className="alert" role="alert">
            Os pedidos pelo site estão pausados agora. <Link to="/">Voltar ao cardápio</Link>
          </p>
        ) : cart.length === 0 ? (
          <section className="card checkout-online__card checkout-online__empty">
            <ShoppingCart size={28} aria-hidden />
            <p>Seu carrinho está vazio.</p>
            <Link to="/" className="btn btn--primary">
              Ver o cardápio
            </Link>
          </section>
        ) : (
          <>
            {/* Seu pedido */}
            <section className="card checkout-online__card">
              <button type="button" className="checkout-online__row" aria-expanded={showItems} onClick={() => setShowItems((v) => !v)}>
                <span className="checkout-online__icon">
                  <ShoppingBag size={20} aria-hidden />
                </span>
                <span className="checkout-online__grow">
                  <strong>
                    Seu pedido: <span className="accent">{count} {count === 1 ? "item" : "itens"}</span>
                  </strong>
                  <small className="muted">{showItems ? "Toque para esconder" : "Toque para ver e mudar"}</small>
                </span>
                <ChevronDown size={20} aria-hidden className={`paid-row__chevron ${showItems ? "is-open" : ""}`} />
              </button>
              {showItems && (
                <ul className="cart-lines checkout-online__lines">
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
                        min={1}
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
            </section>

            {/* Como receber + dados */}
            <section className="card checkout-online__card">
              <h2 className="checkout-online__title">Como quer receber?</h2>
              <div className="segmented segmented--2" role="group" aria-label="Como quer receber">
                {settings.deliveryEnabled && (
                  <button type="button" className="segmented__btn" aria-pressed={mode === "delivery"} onClick={() => setMode("delivery")}>
                    <Bike size={16} aria-hidden /> Delivery
                    {settings.deliveryFeeCents > 0 && <small>+{money(settings.deliveryFeeCents)}</small>}
                  </button>
                )}
                {settings.pickupEnabled && (
                  <button type="button" className="segmented__btn" aria-pressed={mode === "retirada"} onClick={() => setMode("retirada")}>
                    <ShoppingBag size={16} aria-hidden /> Retirar no balcão
                  </button>
                )}
              </div>
              <div className="field-row">
                <label className="field">
                  <span>Seu nome</span>
                  <input value={name} maxLength={60} autoComplete="name" onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span>Telefone (WhatsApp)</span>
                  <input
                    value={phone}
                    maxLength={20}
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="(11) 99999-0000"
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </label>
              </div>
              {mode === "delivery" && (
                <>
                  <label className="field">
                    <span>Endereço de entrega</span>
                    <input
                      value={address}
                      maxLength={200}
                      autoComplete="street-address"
                      placeholder="Rua, número, bairro"
                      onChange={(e) => setAddress(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Complemento ou referência (opcional)</span>
                    <input value={addressNotes} maxLength={100} placeholder="apto, bloco, perto de…" onChange={(e) => setAddressNotes(e.target.value)} />
                  </label>
                </>
              )}
              <label className="field">
                <span>Observação do pedido (opcional)</span>
                <input value={notes} maxLength={200} placeholder="ex.: sem talheres, interfone quebrado" onChange={(e) => setNotes(e.target.value)} />
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => {
                    setRemember(e.target.checked);
                    // Desmarcou: esquece agora (não só no próximo pedido).
                    if (!e.target.checked) saveContact(null);
                  }}
                />
                <span>Lembrar meus dados neste aparelho</span>
              </label>
              {saved && !remember && <small className="muted">Dados esquecidos neste aparelho.</small>}
            </section>

            {/* Total, gorjeta e cupom */}
            <section className="card checkout-online__card">
              <div className="checkout-online__row checkout-online__row--static">
                <span className="checkout-online__icon">
                  <Wallet size={20} aria-hidden />
                </span>
                <span className="checkout-online__grow">
                  <strong>
                    Total: <span className="accent">{money(total)}</span>
                  </strong>
                  <small className="muted">
                    Itens {money(quote?.subtotalCents ?? itemsTotal)}
                    {mode === "delivery" && ` · entrega ${money(quote?.deliveryFeeCents ?? settings.deliveryFeeCents)}`}
                    {quote && quote.discountCents > 0 && ` · desconto −${money(quote.discountCents)}`}
                    {tipCents > 0 && ` · gorjeta ${money(tipCents)}`}
                  </small>
                </span>
              </div>
              {quoteError && (
                <p className="alert" role="alert">
                  {quoteError}
                </p>
              )}

              <div className="field">
                <span id="tip-label">Gorjeta (opcional)</span>
                <div className="chips-wrap checkout-online__chips" role="group" aria-labelledby="tip-label">
                  {TIPS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className="cat-tab"
                      aria-pressed={!otherTip && tip === t}
                      onClick={() => {
                        setOtherTip(false);
                        setTip(t);
                      }}
                    >
                      {t === 0 ? "Não, obrigado" : money(t)}
                    </button>
                  ))}
                  <label className={`checkout-online__other ${otherTip ? "is-on" : ""}`}>
                    <span className="sr-only">Outro valor de gorjeta</span>
                    <span aria-hidden>R$</span>
                    <input
                      inputMode="decimal"
                      placeholder="Outro"
                      value={tipOther}
                      onFocus={() => setOtherTip(true)}
                      onChange={(e) => {
                        setOtherTip(true);
                        setTipOther(e.target.value);
                      }}
                    />
                  </label>
                </div>
              </div>

              <div className="field">
                <span id="coupon-label">Cupom de desconto</span>
                {coupon && quote?.coupon ? (
                  <div className="checkout-online__coupon-ok" role="status">
                    <Ticket size={16} aria-hidden />
                    <span>
                      <strong>{quote.coupon.code}</strong> · {quote.coupon.label}
                    </span>
                    <button
                      type="button"
                      className="btn btn--small btn--ghost"
                      onClick={() => {
                        setCoupon(null);
                        setCouponInput("");
                      }}
                    >
                      Tirar
                    </button>
                  </div>
                ) : (
                  <div className="checkout-online__coupon">
                    <input
                      aria-labelledby="coupon-label"
                      value={couponInput}
                      maxLength={30}
                      placeholder="Digite o código"
                      autoCapitalize="characters"
                      onChange={(e) => {
                        setCouponInput(e.target.value);
                        setCouponError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void applyCoupon();
                        }
                      }}
                    />
                    <button type="button" className="btn btn--small btn--primary" disabled={!couponInput.trim()} onClick={() => void applyCoupon()}>
                      Usar
                    </button>
                  </div>
                )}
                {couponError && (
                  <small className="checkout-online__error" role="alert">
                    {couponError}
                  </small>
                )}
              </div>
            </section>

            {/* Pagamento */}
            <section className="card checkout-online__card">
              <div className="checkout-online__row checkout-online__row--static">
                <span className="checkout-online__icon">
                  <CreditCard size={20} aria-hidden />
                </span>
                <span className="checkout-online__grow">
                  <strong>Pagamento</strong>
                  <small className="muted">Você paga na {where}. Escolha como prefere:</small>
                </span>
              </div>
              <div className="checkout-online__pay" role="group" aria-label="Como vai pagar">
                {(Object.keys(PAYMENT_LABEL) as PaymentPreference[]).map((p) => {
                  const Icon = PAY_ICON[p];
                  return (
                    <button key={p} type="button" className="checkout-online__pay-btn" aria-pressed={pay === p} onClick={() => setPay(p)}>
                      <Icon size={18} aria-hidden /> {PAYMENT_LABEL[p]}
                    </button>
                  );
                })}
              </div>
              {pay === "dinheiro" && (
                <label className="field">
                  <span>Troco para quanto? (opcional)</span>
                  <input inputMode="decimal" value={changeFor} placeholder="ex.: 100,00" onChange={(e) => setChangeFor(e.target.value)} />
                </label>
              )}
              <p className="checkout-online__secure muted small">
                <ShieldCheck size={16} aria-hidden /> Sem cadastro e sem pagamento pelo site. Seus dados só servem para este pedido.
              </p>
            </section>

            <p className="muted small checkout-online__terms">
              Usamos seu nome, telefone{mode === "delivery" ? " e endereço" : ""} só para preparar e
              {mode === "delivery" ? " entregar" : " separar"} este pedido e apagamos depois de 90 dias (30 se
              ele for cancelado antes de ir para a cozinha). Veja o{" "}
              <Link to="/privacidade" target="_blank" rel="noopener">
                aviso de privacidade
              </Link>
              .
            </p>
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </main>

      {open && cart.length > 0 && settings && loaded && (
        <div className="checkout-online__send">
          <button type="button" className="btn btn--primary btn--block" disabled={sending || !!quoteError} onClick={() => void submit()}>
            <Send size={18} aria-hidden /> {sending ? "Enviando…" : `Enviar pedido · ${money(total)}`}
          </button>
        </div>
      )}
    </div>
  );
}
