import { useState } from "react";
import { BellRing, Send, X } from "lucide-react";
import { api } from "../../api/client";
import type { Order, RestaurantTable } from "../../api/types";
import { Modal } from "../../components/Modal";
import { money, since } from "../../lib/format";

const REASONS = ["Pedido repetido", "Ninguém na mesa", "Item em falta", "Cliente desistiu"];

/** Pedido do QR code que ainda espera o garçom (nenhum item enviado à cozinha). */
export function isWaitingCustomerOrder(o: Order) {
  const items = o.items.filter((i) => i.status !== "cancelado");
  return o.source === "cliente" && o.status === "aberto" && items.length > 0 && items.every((i) => i.status === "pendente");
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
    <section className="card inbox" aria-label="Pedidos do QR code para confirmar">
      <header className="inbox__head">
        <BellRing size={18} aria-hidden />
        <h2>Pedidos dos clientes (QR code)</h2>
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
              <strong>
                Mesa {tableNumber(o)} · #{o.id}
              </strong>
              <span className="muted small">
                {o.customerName ? `${o.customerName} · ` : ""}
                {since(o.createdAt, props.now)}
              </span>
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
                  void act(o, () => api(`/orders/${o.id}/send`, { method: "POST" }), `Pedido #${o.id} (mesa ${tableNumber(o)}) enviado para a cozinha.`)
                }
              >
                <Send size={14} aria-hidden /> {busy === o.id ? "Enviando…" : "Enviar para a cozinha"}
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
                `Pedido #${o.id} (mesa ${tableNumber(o)}) recusado.`,
              );
            }}
          >
            <p className="muted">O cliente vê no celular que o pedido foi recusado. Nada vai para a cozinha.</p>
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
