import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Ban, HandCoins, PackageCheck, Plus, Printer } from "lucide-react";
import { api } from "../../api/client";
import type { Order, OrderItem } from "../../api/types";
import { ADMIN, CASHIER, can, useAuth } from "../../auth/AuthContext";
import { Modal } from "../../components/Modal";
import { money } from "../../lib/format";
import { orderStatusLabel } from "../../lib/orders";
import { RESTAURANT_TZ } from "../reports/period";
import { orderCode } from "../dashboard-data";
import { ITEM_STATUS_LABEL, ITEM_STATUS_TONE, orderTitle } from "./order-view";

const hm = new Intl.DateTimeFormat("pt-BR", { timeZone: RESTAURANT_TZ, hour: "2-digit", minute: "2-digit" });
const dayHm = new Intl.DateTimeFormat("pt-BR", { timeZone: RESTAURANT_TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const REASON_MAX = 200;

const TYPE_LABEL = { mesa: "Mesa", balcao: "Balcão", delivery: "Delivery" } as const;

/** Detalhe de um pedido: itens com a etapa e os horários, valores, pagamentos e ações. */
export function OrderDetailModal({
  orderId,
  tableNumber,
  onClose,
  onChanged,
}: {
  orderId: number;
  tableNumber: number | undefined;
  onClose: () => void;
  onChanged: (message: string) => Promise<void>;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = can(user, ADMIN);
  const isCashier = can(user, CASHIER);
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Cancelar: o pedido inteiro (itemId null) ou um item; pede o motivo.
  const [cancelling, setCancelling] = useState<{ itemId: number | null; label: string } | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      setOrder(await api<Order>(`/orders/${orderId}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível abrir o pedido");
    }
  }, [orderId]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
      await onChanged(message);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const print = async () => {
    // Abre a janela já no clique (o navegador bloqueia janela aberta depois de um await).
    const w = window.open("", "_blank", "width=420,height=600");
    setError(null);
    try {
      const text = await api<string>(`/orders/${orderId}/tickets`, { query: { format: "text" }, text: true });
      if (!w) {
        setError("O navegador bloqueou a janela de impressão. Libere pop-ups para este site.");
        return;
      }
      const pre = w.document.createElement("pre");
      pre.style.cssText = "font: 14px/1.4 monospace; white-space: pre-wrap; margin: 0;";
      pre.textContent = text; // texto puro: nada vira HTML
      w.document.title = `Comanda #${orderId}`;
      w.document.body.replaceChildren(pre);
      w.focus();
      w.print();
    } catch (e) {
      w?.close();
      setError(e instanceof Error ? e.message : "Não foi possível gerar a comanda");
    }
  };

  const confirmCancel = async () => {
    if (!cancelling) return;
    const r = reason.trim();
    if (!r) return setError("Informe o motivo do cancelamento.");
    const ok = await run(
      () =>
        cancelling.itemId === null
          ? api(`/orders/${orderId}/cancel`, { method: "POST", body: { reason: r } })
          : api(`/orders/${orderId}/items/${cancelling.itemId}/cancel`, { method: "POST", body: { reason: r } }),
      cancelling.itemId === null ? `Pedido #${orderId} cancelado.` : `${cancelling.label} cancelado no pedido #${orderId}.`,
    );
    if (ok) {
      setCancelling(null);
      setReason("");
    }
  };

  const title = `Pedido #${orderId}`;
  if (!order) {
    return (
      <Modal title={title} onClose={onClose}>
        {error ? (
          <p className="alert" role="alert">
            {error}
          </p>
        ) : (
          <div className="skeleton skeleton--list" />
        )}
      </Modal>
    );
  }

  if (cancelling) {
    return (
      <Modal title={cancelling.itemId === null ? `Cancelar o pedido #${orderId}?` : `Cancelar ${cancelling.label}?`} onClose={() => setCancelling(null)}>
        <div className="form">
          <p className="muted">
            {cancelling.itemId === null
              ? "Todos os itens saem do pedido. O que a cozinha já usou do estoque não volta."
              : "O item sai do pedido e do total. O que a cozinha já usou do estoque não volta."}
          </p>
          <label className="field">
            <span>Motivo</span>
            <textarea rows={3} value={reason} maxLength={REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder="ex.: cliente desistiu" />
            <small className="muted">
              {reason.length}/{REASON_MAX}
            </small>
          </label>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void confirmCancel()}>
            {busy ? "Aguarde…" : cancelling.itemId === null ? "Cancelar pedido" : "Cancelar item"}
          </button>
        </div>
      </Modal>
    );
  }

  const active = order.status !== "fechado" && order.status !== "cancelado";
  const hasReady = order.items.some((i) => (i.children.length ? i.children : [i]).some((c) => c.status === "pronto"));
  const wasSent = order.items.some((i) => (i.children.length ? i.children : [i]).some((c) => c.times?.sentAt));
  const t = order.totals;

  return (
    <Modal title={title} onClose={onClose}>
      <div className="order-detail">
        <div className="order-detail__head">
          <span className={`code code--${order.type}`} title={TYPE_LABEL[order.type]}>
            {orderCode(order, tableNumber)}
          </span>
          <span className="finance-row__main">
            <strong>{orderTitle(order, tableNumber)}</strong>
            <small className="muted">{TYPE_LABEL[order.type]}</small>
            <small className="muted">
              Aberto em {dayHm.format(new Date(order.createdAt))}
              {order.createdByName ? ` por ${order.createdByName}` : order.source === "cliente" ? " pelo QR da mesa" : ""}
              {order.closedAt && ` · ${order.status === "cancelado" ? "cancelado" : "pago"} às ${hm.format(new Date(order.closedAt))}`}
            </small>
          </span>
          <span className={`chip chip--${order.status === "cancelado" ? "danger" : order.status === "fechado" ? "money" : "info"}`}>
            {orderStatusLabel(order)}
          </span>
        </div>

        {order.status === "cancelado" && order.cancelReason && (
          <p className="alert">Motivo do cancelamento: {order.cancelReason}</p>
        )}

        {(order.customerPhone || order.deliveryAddress || order.notes) && (
          <dl className="order-detail__info">
            {order.customerPhone && (
              <>
                <dt>Telefone</dt>
                <dd>{order.customerPhone}</dd>
              </>
            )}
            {order.deliveryAddress && (
              <>
                <dt>Endereço</dt>
                <dd>{order.deliveryAddress}</dd>
              </>
            )}
            {order.notes && (
              <>
                <dt>Observação</dt>
                <dd>{order.notes}</dd>
              </>
            )}
          </dl>
        )}

        <ul className="order-detail__items">
          {order.items.map((i) => (
            <ItemRow
              key={i.id}
              item={i}
              canCancel={isAdmin && active && i.status !== "cancelado"}
              onCancel={() => {
                setReason("");
                setError(null);
                setCancelling({ itemId: i.id, label: `${i.quantity}× ${i.productName}` });
              }}
            />
          ))}
        </ul>

        <dl className="order-detail__totals">
          <dt>Itens</dt>
          <dd>{money(t.subtotalCents)}</dd>
          {t.serviceFeeCents > 0 && (
            <>
              <dt>Serviço</dt>
              <dd>{money(t.serviceFeeCents)}</dd>
            </>
          )}
          {t.deliveryFeeCents > 0 && (
            <>
              <dt>Entrega</dt>
              <dd>{money(t.deliveryFeeCents)}</dd>
            </>
          )}
          {t.discountCents > 0 && (
            <>
              <dt>Desconto</dt>
              <dd>−{money(t.discountCents)}</dd>
            </>
          )}
          <dt className="order-detail__total">Total</dt>
          <dd className="order-detail__total">{money(t.totalCents)}</dd>
        </dl>

        {order.type === "mesa" ? (
          <p className="muted small">Pedido de mesa: o pagamento é feito na conta da mesa.</p>
        ) : order.payments && order.payments.length > 0 ? (
          <div>
            <h3 className="order-detail__sub">Pagamentos</h3>
            <dl className="order-detail__totals">
              {order.payments.map((p, k) => (
                <div key={k} className="order-detail__pair">
                  <dt>{p.methodName}</dt>
                  <dd>{money(p.amountCents)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}

        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        <div className="order-detail__actions">
          {active && hasReady && (
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void run(() => api(`/orders/${orderId}/deliver`, { method: "POST" }), `Itens prontos do pedido #${orderId} entregues.`)}>
              <PackageCheck size={16} aria-hidden /> Marcar prontos como entregues
            </button>
          )}
          {active && isCashier && order.type !== "mesa" && (
            <button type="button" className="btn" onClick={() => navigate(`/caixa?pedido=${orderId}`)}>
              <HandCoins size={16} aria-hidden /> Cobrar no caixa
            </button>
          )}
          {active && isCashier && order.type === "mesa" && order.billId && (
            <button type="button" className="btn" onClick={() => navigate(`/caixa?conta=${order.billId}`)}>
              <HandCoins size={16} aria-hidden /> Conta da mesa
            </button>
          )}
          {active && order.type === "mesa" && order.tableId && (
            <button type="button" className="btn" onClick={() => navigate(`/pedidos?mesa=${order.tableId}`)}>
              <Plus size={16} aria-hidden /> Lançar mais para a mesa
            </button>
          )}
          {wasSent && (
            <button type="button" className="btn" onClick={() => void print()}>
              <Printer size={16} aria-hidden /> Reimprimir comanda
            </button>
          )}
          {active && isAdmin && (
            <button
              type="button"
              className="btn btn--ghost order-detail__danger"
              onClick={() => {
                setReason("");
                setError(null);
                setCancelling({ itemId: null, label: `pedido #${orderId}` });
              }}
            >
              <Ban size={16} aria-hidden /> Cancelar pedido
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function ItemRow({ item, canCancel, onCancel }: { item: OrderItem; canCancel: boolean; onCancel: () => void }) {
  const combo = item.children.length > 0;
  return (
    <li className={`order-detail__item ${item.status === "cancelado" ? "order-detail__item--off" : ""}`}>
      <div className="order-detail__item-top">
        <span className="finance-row__main">
          <strong>
            {item.quantity}× {item.productName}
          </strong>
          {item.notes && <small className="muted">Obs.: {item.notes}</small>}
          {item.status === "cancelado" && item.cancelReason && <small className="muted">Cancelado: {item.cancelReason}</small>}
          {!combo && <Times item={item} />}
        </span>
        <span className="finance-row__value">
          {!combo && <span className={`chip chip--${ITEM_STATUS_TONE[item.status] ?? "neutral"}`}>{ITEM_STATUS_LABEL[item.status] ?? item.status}</span>}
          <span>{money(item.totalCents)}</span>
        </span>
      </div>
      {combo && (
        <ul className="order-detail__children">
          {item.children.map((c) => (
            <li key={c.id}>
              <span className="finance-row__main">
                <span>{c.productName}</span>
                {c.notes && <small className="muted">Obs.: {c.notes}</small>}
                <Times item={c} />
              </span>
              <span className={`chip chip--${ITEM_STATUS_TONE[c.status] ?? "neutral"}`}>{ITEM_STATUS_LABEL[c.status] ?? c.status}</span>
            </li>
          ))}
        </ul>
      )}
      {canCancel && (
        <button type="button" className="btn btn--small btn--ghost order-detail__danger" onClick={onCancel}>
          Cancelar item
        </button>
      )}
    </li>
  );
}

/** "enviado 19:30 · começou 19:35 · pronto 19:50 · entregue 19:52". */
function Times({ item }: { item: OrderItem }) {
  const t = item.times;
  if (!t) return null;
  const steps: [string, string | null][] = [
    ["enviado", t.sentAt],
    ["começou", t.startedAt],
    ["pronto", t.readyAt],
    ["entregue", t.deliveredAt],
  ];
  const shown = steps.filter(([, at]) => at);
  if (!shown.length) return null;
  return <small className="muted">{shown.map(([label, at]) => `${label} ${hm.format(new Date(at!))}`).join(" · ")}</small>;
}
