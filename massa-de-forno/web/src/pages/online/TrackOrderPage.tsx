import { useCallback } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Bike, Check, ChefHat, Clock, PackageCheck, ShoppingBag, XCircle } from "lucide-react";
import { api } from "../../api/client";
import type { OnlineOrder } from "../../api/types";
import { Logo } from "../../components/Logo";
import { ThemeToggle } from "../../components/ThemeToggle";
import { money } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { PAYMENT_LABEL } from "./online";

/** Situação do pedido online em palavras (depende de ser delivery ou retirada). */
export function STATUS_LABEL(o: Pick<OnlineOrder, "status" | "type">): { label: string; tone: string } {
  const delivery = o.type === "delivery";
  switch (o.status) {
    case "aguardando":
      return { label: "Esperando a loja confirmar", tone: "chip--warn" };
    case "na_cozinha":
      return { label: "Na cozinha", tone: "chip--info" };
    case "pronto":
      return { label: delivery ? "Pronto, saindo para entrega" : "Pronto para retirar", tone: "chip--ok" };
    case "entregue":
      return { label: delivery ? "Entregue" : "Retirado", tone: "chip--ok" };
    case "fechado":
      return { label: "Pago", tone: "" };
    case "recusado":
      return { label: "Não aceito pela loja", tone: "chip--danger" };
  }
}

const STEPS = ["aguardando", "na_cozinha", "pronto", "entregue"] as const;

/** Acompanhar o pedido online pelo código secreto (sem login). */
export function TrackOrderPage() {
  const code = useParams().code ?? "";
  const loader = useCallback(() => api<OnlineOrder>(`/public/online/orders/${encodeURIComponent(code)}`), [code]);
  const { data: o, error } = usePolling(loader, 15_000);
  const notFound = error && /não encontrado/i.test(error);

  const delivery = o?.type === "delivery";
  const reached = o ? (o.status === "fechado" ? STEPS.length : STEPS.indexOf(o.status as (typeof STEPS)[number])) : -1;
  const stepLabel = (s: (typeof STEPS)[number]) =>
    ({
      aguardando: "Pedido recebido",
      na_cozinha: "Confirmado, na cozinha",
      pronto: delivery ? "Saiu para entrega" : "Pronto para retirar",
      entregue: delivery ? "Entregue" : "Retirado",
    })[s];
  const StepIcon = { aguardando: Clock, na_cozinha: ChefHat, pronto: delivery ? Bike : PackageCheck, entregue: Check };

  return (
    <div className="public">
      <header className="topbar public__bar">
        <Link to="/" className="public__home" aria-label="Massa de Forno — cardápio">
          <Logo />
        </Link>
        <div className="topbar__actions">
          <ThemeToggle />
        </div>
      </header>
      <main className="content public__content track">
        <Link to="/" className="btn btn--small btn--ghost track__back">
          <ArrowLeft size={16} aria-hidden /> Voltar ao cardápio
        </Link>
        {notFound ? (
          <p className="alert" role="alert">
            Não achamos este pedido. Confira o link ou ligue para a loja.
          </p>
        ) : !o ? (
          error ? (
            <p className="alert" role="alert">
              {error}
            </p>
          ) : (
            <div className="skeleton skeleton--list" />
          )
        ) : (
          <>
            <section className="card track__head">
              <span className="muted small">
                {delivery ? <Bike size={14} aria-hidden /> : <ShoppingBag size={14} aria-hidden />} {delivery ? "Delivery" : "Retirada no balcão"}
              </span>
              <h1>Pedido #{o.id}</h1>
              <span className={`chip ${STATUS_LABEL(o).tone}`}>{STATUS_LABEL(o).label}</span>
              {o.status === "recusado" ? (
                <p className="track__refused">
                  <XCircle size={18} aria-hidden /> A loja não pôde aceitar este pedido. Nada foi cobrado. Se quiser, ligue para a loja ou faça
                  outro pedido.
                </p>
              ) : (
                <ol className="track__steps">
                  {STEPS.map((s, i) => {
                    const Icon = StepIcon[s];
                    const state = i < reached ? "done" : i === reached ? "now" : "todo";
                    return (
                      <li key={s} className={`track__step track__step--${state}`} aria-current={state === "now" ? "step" : undefined}>
                        <span className="track__dot">
                          <Icon size={16} aria-hidden />
                        </span>
                        <span>{stepLabel(s)}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
              {o.status === "aguardando" && (
                <p className="muted small">Se a loja não confirmar em até 2 horas, o pedido é recusado sozinho e nada é cobrado.</p>
              )}
              <p className="muted small">Esta página se atualiza sozinha. Guarde o link para acompanhar depois.</p>
            </section>

            <section className="card track__items">
              <h2>Itens</h2>
              <ul>
                {o.items.map((i, n) => (
                  <li key={n}>
                    <span>
                      {i.quantity}× {i.name}
                      {i.choices.length > 0 && <small className="muted"> ({i.choices.join(", ")})</small>}
                      {i.notes && <small className="muted"> · “{i.notes}”</small>}
                    </span>
                  </li>
                ))}
              </ul>
              <dl className="totals">
                <div>
                  <dt>Itens</dt>
                  <dd>{money(o.subtotalCents)}</dd>
                </div>
                {o.deliveryFeeCents > 0 && (
                  <div>
                    <dt>Taxa de entrega</dt>
                    <dd>{money(o.deliveryFeeCents)}</dd>
                  </div>
                )}
                {o.discountCents > 0 && (
                  <div>
                    <dt>Desconto</dt>
                    <dd>−{money(o.discountCents)}</dd>
                  </div>
                )}
                {o.tipCents > 0 && (
                  <div>
                    <dt>Gorjeta</dt>
                    <dd>{money(o.tipCents)}</dd>
                  </div>
                )}
                <div className="totals__total">
                  <dt>Total</dt>
                  <dd>{money(o.totalCents)}</dd>
                </div>
              </dl>
              {o.paymentPreference && (
                <p className="muted small">
                  Pagamento na {delivery ? "entrega" : "retirada"}: {PAYMENT_LABEL[o.paymentPreference]}
                  {o.changeForCents ? ` · troco para ${money(o.changeForCents)}` : ""}
                </p>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
