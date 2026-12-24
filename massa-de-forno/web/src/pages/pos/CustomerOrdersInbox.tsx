import { useState } from "react";
import { BellRing, Bike, Phone, Send, ShoppingBag, X } from "lucide-react";
import { api } from "../../api/client";
import type { Order, RestaurantTable } from "../../api/types";
import { Modal } from "../../components/Modal";
import { money, since } from "../../lib/format";
import { AUTO_REJECT_MINUTES, PAYMENT_LABEL } from "../online/online";

const REASONS = ["Pedido repetido", "Ninguém na mesa", "Item em falta", "Cliente desistiu", "Fora da área de entrega"];

/**
 * Pedido do cliente (QR ou site) que ainda espera a equipe: nenhum item foi à cozinha, nem um que
 * depois foi cancelado (troca de prato). Mesma regra de `wasAccepted` na API.
 */
export function isWaitingCustomerOrder(o: Order) {
  const accepted = o.items.some((i) => i.times?.sentAt || i.children.some((c) => c.times?.sentAt));
  const items = o.items.filter((i) => i.status !== "cancelado");
  return o.source === "cliente" && o.status === "aberto" && !accepted && items.length > 0 && items.every((i) => i.status === "pendente");
}

/** Minutos até o pedido do site ser recusado sozinho (pedido da mesa não vence: null). */
function minutesLeft(o: Order, now: Date): number | null {
  if (o.type === "mesa") return null;
  const left = AUTO_REJECT_MINUTES - Math.floor((now.getTime() - new Date(o.createdAt).getTime()) / 60_000);
  return Math.max(0, left);
}

/**
 * Pedidos feitos pelos clientes no QR code da mesa: o garçom confere e envia para a
 * cozinha (aí o estoque baixa) ou recusa com um motivo.
 */
export function CustomerOrdersInbox(props: {
  orders: Order[] | null;
  tables: RestaurantTable[];
  now: Date;
  onChanged: (message: string) => void | Promise<void>;
}) {
  const waiting = (props.orders ?? []).filter(isWaitingCustomerOrder).sort((a, b) => a.id - b.id);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<Order | null>(null);
  const [reason, setReason] = useState("");

  if (!waiting.length) return null;
  const tableNumber = (o: Order) => props.tables.find((t) => t.id === o.tableId)?.number ?? "?";
  /** "Mesa 3", "Delivery" ou "Retirada" (pedido do site). */
  const where = (o: Order) => (o.type === "mesa" ? `Mesa ${tableNumber(o)}` : o.type === "delivery" ? "Delivery" : "Retirada");

  async function act(o: Order, fn: () => Promise<unknown>, message: string) {
    setBusy(o.id);
    setError(null);
    try {
      await fn();
      setRejecting(null);
      await props.onChanged(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card inbox" aria-label="Pedidos dos clientes para confirmar">
      <header className="inbox__head">
        <BellRing size={18} aria-hidden />
        <h2>Pedidos dos clientes (QR da mesa e site)</h2>
        <span className="chip chip--warn">{waiting.length} para confirmar</span>
      </header>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <ul className="inbox__list">
        {waiting.map((o) => (
          <li key={o.id} className="inbox__order">
            <div className="inbox__top">
              <strong className="inbox__where">
                {o.type === "delivery" && <Bike size={16} aria-hidden />}
                {o.type === "balcao" && <ShoppingBag size={16} aria-hidden />}
                {where(o)} · #{o.id}
              </strong>
              <span className="muted small">
                {o.customerName ? `${o.customerName} · ` : ""}
                {since(o.createdAt, props.now)}
              </span>
              {(() => {
                const left = minutesLeft(o, props.now);
                if (left === null) return null;
                return (
                  <span className={`chip ${left <= 15 ? "chip--danger" : "chip--warn"} inbox__expires`} title="Pedido do site sem resposta é recusado sozinho">
                    {left > 0 ? `recusa sozinho em ${left} min` : "recusando agora"}
                  </span>
                );
              })()}
            </div>
            <ul className="inbox__items">
              {o.items
                .filter((i) => i.status !== "cancelado")
                .map((i) => (
                  <li key={i.id}>
                    {i.quantity}× {i.productName}
                    {i.children.length > 0 && <small className="muted"> ({i.children.map((c) => c.productName).join(", ")})</small>}
                    {i.notes && <em className="muted"> · “{i.notes}”</em>}
                  </li>
                ))}
            </ul>
            {o.notes && <p className="muted small">Obs.: {o.notes}</p>}
            {o.type !== "mesa" && (
              <dl className="order-detail__info inbox__online">
                {o.customerPhone && (
                  <>
                    <dt>Telefone</dt>
                    <dd>
                      <a href={`tel:${o.customerPhone}`}>
                        <Phone size={12} aria-hidden /> {o.customerPhone}
                      </a>
                    </dd>
                  </>
                )}
                {o.deliveryAddress && (
                  <>
                    <dt>Endereço</dt>
                    <dd>{o.deliveryAddress}</dd>
                  </>
                )}
                {o.online?.paymentPreference && (
                  <>
                    <dt>Paga com</dt>
                    <dd>
                      {PAYMENT_LABEL[o.online.paymentPreference]}
                      {o.online.changeForCents ? ` · troco para ${money(o.online.changeForCents)}` : ""}
                    </dd>
                  </>
                )}
                {(o.totals.deliveryFeeCents > 0 || o.totals.discountCents > 0 || o.totals.tipCents > 0) && (
                  <>
                    <dt>Valores</dt>
                    <dd>
                      itens {money(o.totals.subtotalCents)}
                      {o.totals.deliveryFeeCents > 0 && ` · entrega ${money(o.totals.deliveryFeeCents)}`}
                      {o.totals.discountCents > 0 && ` · desconto −${money(o.totals.discountCents)}${o.online?.couponCode ? ` (${o.online.couponCode})` : ""}`}
                      {o.totals.tipCents > 0 && ` · gorjeta ${money(o.totals.tipCents)}`}
                    </dd>
                  </>
                )}
              </dl>
            )}
            <div className="inbox__actions">
              <strong>{money(o.totals.totalCents)}</strong>
              <button
                type="button"
                className="btn btn--small"
                disabled={busy !== null}
                onClick={() => {
                  setReason("");
                  setRejecting(o);
                }}
              >
                <X size={14} aria-hidden /> Recusar
              </button>
              <button
                type="button"
                className="btn btn--small btn--primary"
                disabled={busy !== null}
                onClick={() =>
                  void act(o, () => api(`/orders/${o.id}/send`, { method: "POST" }), `Pedido #${o.id} (${where(o).toLowerCase()}) enviado para a cozinha.`)
                }
              >
                <Send size={14} aria-hidden /> {busy === o.id ? "Enviando…" : o.type === "mesa" ? "Enviar para a cozinha" : "Aceitar e enviar à cozinha"}
              </button>
            </div>
          </li>
        ))}
      </ul>

      {rejecting && (
        <Modal title={`Recusar pedido #${rejecting.id}`} onClose={() => setRejecting(null)}>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              const o = rejecting;
              void act(
                o,
                () => api(`/orders/${o.id}/reject`, { method: "POST", body: { reason: reason.trim() } }),
                `Pedido #${o.id} (${where(o).toLowerCase()}) recusado.`,
              );
            }}
          >
            <p className="muted">
              O cliente vê no celular que o pedido foi recusado. Nada vai para a cozinha.
              {rejecting.type !== "mesa" && " Se puder, avise pelo telefone."}
            </p>
            <div className="chips-scroll" role="group" aria-label="Motivos comuns">
              {REASONS.map((r) => (
                <button key={r} type="button" className="cat-tab" aria-pressed={reason === r} onClick={() => setReason(r)}>
                  {r}
                </button>
              ))}
            </div>
            <label className="field">
              <span>Motivo</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} required />
            </label>
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="btn btn--primary btn--block" disabled={!reason.trim() || busy !== null}>
              Recusar pedido
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
