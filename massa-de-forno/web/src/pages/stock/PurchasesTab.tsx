import { useCallback, useState, type ReactNode } from "react";
import { CheckCircle2, Copy, PackageCheck, Send, ShoppingCart, Sparkles, X } from "lucide-react";
import { api } from "../../api/client";
import type { PurchaseOrder, PurchaseStatus, ShoppingList } from "../../api/types";
import { money } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { Modal } from "../../components/Modal";
import { brDate, parseQty, PURCHASE_STATUS_LABEL, qty } from "./stock";

interface Data {
  purchases: PurchaseOrder[];
  shopping: ShoppingList;
}

async function load(): Promise<Data> {
  const [purchases, shopping] = await Promise.all([api<PurchaseOrder[]>("/purchases"), api<ShoppingList>("/purchases/shopping-list")]);
  return { purchases: purchases.sort((a, b) => b.id - a.id), shopping };
}

type Filter = "abertos" | PurchaseStatus;

const STATUS_CHIP: Record<PurchaseStatus, string> = {
  rascunho: "",
  enviado: "chip--info",
  recebido: "chip--ok",
  cancelado: "chip--danger",
};

/** Compras: o que está acabando (lista automática), pedidos de compra e recebimento. */
export function PurchasesTab({ isAdmin, switcher }: { isAdmin: boolean; switcher: ReactNode }) {
  const { data, error, refresh } = usePolling(load, 30_000);
  const [filter, setFilter] = useState<Filter>("abertos");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const purchases = data?.purchases ?? [];
  const open = (p: PurchaseOrder) => p.status === "rascunho" || p.status === "enviado";
  const shown = purchases.filter((p) => (filter === "abertos" ? open(p) : p.status === filter));
  const selected = purchases.find((p) => p.id === selectedId) ?? null;

  const onDone = useCallback(
    async (message: string) => {
      setDone(message);
      setActionError(null);
      await refresh();
    },
    [refresh],
  );

  const generate = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const r = await api<{ created: PurchaseOrder[]; withoutSupplier: { ingredientName: string }[] }>("/purchases/shopping-list/generate", {
        method: "POST",
      });
      const parts = [
        r.created.length > 0
          ? `${r.created.length} ${r.created.length === 1 ? "pedido de compra criado" : "pedidos de compra criados"} em rascunho.`
          : "Nenhum pedido criado.",
      ];
      if (r.withoutSupplier.length > 0)
        parts.push(`Sem fornecedor preferido (cadastre no insumo): ${r.withoutSupplier.map((i) => i.ingredientName).join(", ")}.`);
      setFilter("abertos");
      await onDone(parts.join(" "));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Não foi possível gerar os pedidos");
    } finally {
      setBusy(false);
    }
  };

  const shopping = data?.shopping;
  const toBuy = shopping?.groups.flatMap((g) => g.items.map((i) => ({ ...i, supplierName: g.supplierName }))) ?? [];

  return (
    <div className={`pos stock-page ${selected ? "pos--panel-open" : ""}`}>
      <div className="pos__main">
        <header className="page__head">
          <h1>
            <ShoppingCart size={24} aria-hidden /> Estoque
          </h1>
          <div className="tables-page__tools">{switcher}</div>
        </header>

        {done && (
          <p className="alert alert--ok alert--row" role="status">
            <CheckCircle2 size={18} aria-hidden />
            <span>{done}</span>
          </p>
        )}
        {(error || actionError) && (
          <p className="alert" role="alert">
            {actionError ?? error}
          </p>
        )}

        <section className="card list-card">
          <header className="list-card__head">
            <h2>Precisa comprar</h2>
            {shopping && shopping.estimatedTotalCents > 0 && <span className="muted small">≈ {money(shopping.estimatedTotalCents)}</span>}
          </header>
          {!shopping ? (
            <div className="skeleton skeleton--list" />
          ) : toBuy.length === 0 ? (
            <p className="empty">Nada no ponto de pedido: o estoque mais o que já foi pedido cobre o mínimo.</p>
          ) : (
            <>
              <ul className="stock-history shopping-list">
                {toBuy.map((i) => (
                  <li key={i.ingredientId}>
                    <span>
                      <strong>{i.ingredientName}</strong>
                      <small className="muted">
                        {" "}
                        · tem {qty(i.stockQuantity, i.stockUnit)}
                        {i.incomingQuantity > 0 && `, a caminho ${qty(i.incomingQuantity, i.stockUnit)}`} · mínimo {qty(i.minStock, i.stockUnit)} ·{" "}
                        {i.supplierName ?? "sem fornecedor"}
                      </small>
                    </span>
                    <strong>
                      {qty(i.suggestedQuantity, i.purchaseUnit)}
                      <small className="muted"> ≈ {money(i.estimatedCostCents)}</small>
                    </strong>
                  </li>
                ))}
              </ul>
              {isAdmin ? (
                <button type="button" className="btn btn--primary shopping-list__btn" disabled={busy} onClick={() => void generate()}>
                  <Sparkles size={16} aria-hidden /> {busy ? "Gerando…" : "Gerar pedidos de compra"}
                </button>
              ) : (
                <p className="muted small">O dono ou o gerente gera os pedidos de compra.</p>
              )}
            </>
          )}
        </section>

        <div className="chips-scroll" role="group" aria-label="Filtrar pedidos de compra">
          {(["abertos", "rascunho", "enviado", "recebido", "cancelado"] as const).map((f) => (
            <button key={f} type="button" className="cat-tab" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "abertos" ? "Em aberto" : PURCHASE_STATUS_LABEL[f]}{" "}
              <span className="tab__count">{f === "abertos" ? purchases.filter(open).length : purchases.filter((p) => p.status === f).length}</span>
            </button>
          ))}
        </div>

        <section className="card list-card">
          {!data ? (
            <div className="skeleton skeleton--list" />
          ) : shown.length === 0 ? (
            <p className="empty">Nenhum pedido de compra {filter === "abertos" ? "em aberto" : `com status "${PURCHASE_STATUS_LABEL[filter]}"`}.</p>
          ) : (
            <ul className="stock-list">
              {shown.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="stock-row"
                    aria-pressed={selectedId === p.id}
                    onClick={() => {
                      setSelectedId(p.id);
                      setDone(null);
                      setActionError(null);
                    }}
                  >
                    <span className="stock-row__main">
                      <strong>
                        #{p.id} · {p.supplierName}
                      </strong>
                      <small className="muted">
                        {p.items.length} {p.items.length === 1 ? "item" : "itens"}
                        {p.expectedDate && p.status === "enviado" && ` · previsão ${brDate(p.expectedDate)}`}
                        {p.status === "rascunho" && ` · criado ${brDate(p.createdAt)}`}
                      </small>
                    </span>
                    <span className="stock-row__qty">
                      <strong>{money(p.receivedTotalCents ?? p.totalCents)}</strong>
                      <span className={`chip ${STATUS_CHIP[p.status]}`}>{PURCHASE_STATUS_LABEL[p.status]}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="pos__panel">
        {selected ? (
          <PurchasePanel key={selected.id} purchase={selected} isAdmin={isAdmin} onDone={onDone} onClose={() => setSelectedId(null)} />
        ) : (
          <aside className="card pos-panel checkout-empty">
            <ShoppingCart size={32} aria-hidden />
            <p>Escolha um pedido de compra para enviar ao fornecedor ou receber a mercadoria.</p>
          </aside>
        )}
      </div>
      {selected && <div className="sheet-backdrop" onClick={() => setSelectedId(null)} />}
    </div>
  );
}

function PurchasePanel({
  purchase: p,
  isAdmin,
  onDone,
  onClose,
}: {
  purchase: PurchaseOrder;
  isAdmin: boolean;
  onDone: (message: string) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const run = async (fn: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onDone(success);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const showMessage = async () => {
    setError(null);
    try {
      setMessage(await api<string>(`/purchases/${p.id}/message`, { text: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível montar a mensagem");
    }
  };

  const copy = async () => {
    if (!message) return;
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Não deu para copiar: selecione o texto e copie.");
    }
  };

  return (
    <aside className="card pos-panel stock-panel" aria-label={`Pedido de compra ${p.id}`}>
      <header className="pos-panel__head">
        <h2>
          Compra #{p.id} · {p.supplierName}
        </h2>
        <button type="button" className="icon-btn icon-btn--ghost pos-panel__close" onClick={onClose} aria-label="Fechar">
          <X size={18} />
        </button>
      </header>
      <div className="pos-panel__body">
        <p className="muted small">
          <span className={`chip ${STATUS_CHIP[p.status]}`}>{PURCHASE_STATUS_LABEL[p.status]}</span>{" "}
          {p.status === "enviado" && p.expectedDate && `previsão de entrega ${brDate(p.expectedDate)}`}
          {p.status === "recebido" && p.invoiceNumber && `nota ${p.invoiceNumber}`}
          {p.status === "cancelado" && p.cancelReason && `motivo: ${p.cancelReason}`}
        </p>
        {p.notes && <p className="muted small">Obs.: {p.notes}</p>}

        <ul className="stock-history">
          {p.items.map((i) => (
            <li key={i.id}>
              <span>
                {i.ingredientName}
                <small className="muted">
                  {" "}
                  · {qty(i.quantity, i.unit)} × {money(i.unitPriceCents)}
                  {i.receivedQuantity !== null &&
                    ` · chegou ${qty(i.receivedQuantity, i.unit)}${i.receivedPriceCents !== null && i.receivedPriceCents !== i.unitPriceCents ? ` a ${money(i.receivedPriceCents)}` : ""}`}
                  {i.expiresAt && ` · validade ${brDate(i.expiresAt)}`}
                </small>
              </span>
              <strong>{money(i.receivedTotalCents ?? i.totalCents)}</strong>
            </li>
          ))}
        </ul>
        <dl className="totals">
          <div className="totals__total">
            <dt>{p.receivedTotalCents !== null ? "Total recebido" : "Total"}</dt>
            <dd>{money(p.receivedTotalCents ?? p.totalCents)}</dd>
          </div>
        </dl>

        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        <div className="table-panel__actions">
          {isAdmin && p.status === "rascunho" && (
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => void run(() => api(`/purchases/${p.id}/send`, { method: "POST" }), `Compra #${p.id} marcada como enviada.`).then((ok) => { if (ok) void showMessage(); })}
            >
              <Send size={16} aria-hidden /> Marcar como enviado
            </button>
          )}
          {(p.status === "rascunho" || p.status === "enviado") && (
            <button type="button" className={`btn ${p.status === "enviado" || !isAdmin ? "btn--primary" : ""}`} disabled={busy} onClick={() => setReceiving(true)}>
              <PackageCheck size={16} aria-hidden /> Receber mercadoria
            </button>
          )}
          {isAdmin && p.status !== "cancelado" && (
            <button type="button" className="btn" disabled={busy} onClick={() => void showMessage()}>
              <Copy size={16} aria-hidden /> Mensagem para o fornecedor
            </button>
          )}
          {isAdmin && (p.status === "rascunho" || p.status === "enviado") && (
            <button type="button" className="btn btn--ghost text-danger" disabled={busy} onClick={() => setCancelling(true)}>
              Cancelar compra
            </button>
          )}
        </div>
      </div>

      {message !== null && (
        <Modal title={`Mensagem da compra #${p.id}`} onClose={() => setMessage(null)}>
          <div className="form">
            <pre className="receipt">{message}</pre>
            <button type="button" className="btn btn--primary" onClick={() => void copy()}>
              <Copy size={16} aria-hidden /> {copied ? "Copiado!" : "Copiar texto"}
            </button>
          </div>
        </Modal>
      )}
      {receiving && (
        <ReceiveModal
          purchase={p}
          isAdmin={isAdmin}
          onClose={() => setReceiving(false)}
          onDone={async (msg) => {
            setReceiving(false);
            await onDone(msg);
          }}
        />
      )}
      {cancelling && (
        <CancelModal
          purchase={p}
          onClose={() => setCancelling(false)}
          onDone={async () => {
            setCancelling(false);
            await onDone(`Compra #${p.id} cancelada.`);
          }}
        />
      )}
    </aside>
  );
}

interface ReceiveRow {
  quantity: string;
  price: string;
  expiresAt: string;
  batchCode: string;
}

/** Conferência: o que chegou de cada item (0 = não veio), preço da nota (dono/gerente), validade e lote. */
function ReceiveModal({
  purchase: p,
  isAdmin,
  onClose,
  onDone,
}: {
  purchase: PurchaseOrder;
  isAdmin: boolean;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}) {
  // Itens de quando a conferência abriu: a atualização automática não muda a lista no meio.
  const [items] = useState(p.items);
  const [rows, setRows] = useState<Record<number, ReceiveRow>>(() =>
    Object.fromEntries(
      items.map((i) => [i.id, { quantity: String(i.quantity).replace(".", ","), price: (i.unitPriceCents / 100).toFixed(2).replace(".", ","), expiresAt: "", batchCode: "" }]),
    ),
  );
  const [invoice, setInvoice] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (id: number, patch: Partial<ReceiveRow>) => setRows((r) => ({ ...r, [id]: { ...r[id]!, ...patch } }));

  const total = items.reduce((sum, i) => {
    const r = rows[i.id]!;
    const q = parseQty(r.quantity) ?? 0;
    const pr = isAdmin ? Math.round((parseQty(r.price) ?? 0) * 100) : i.unitPriceCents;
    return sum + Math.round(q * pr);
  }, 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const checked = [];
    for (const i of items) {
      const r = rows[i.id]!;
      const q = parseQty(r.quantity);
      if (q === null) return setError(`Quantidade inválida em ${i.ingredientName} (use 0 se não veio).`);
      const priceCents = isAdmin ? parseQty(r.price) : null;
      if (isAdmin && priceCents === null) return setError(`Preço inválido em ${i.ingredientName}.`);
      const unitPriceCents = isAdmin ? Math.round(priceCents! * 100) : undefined;
      checked.push({
        itemId: i.id,
        quantity: q,
        unitPriceCents: unitPriceCents !== undefined && unitPriceCents !== i.unitPriceCents ? unitPriceCents : undefined,
        expiresAt: r.expiresAt || undefined,
        batchCode: r.batchCode.trim() || undefined,
      });
    }
    if (checked.every((i) => i.quantity === 0)) return setError("Nada chegou? Então cancele a compra em vez de receber.");
    setBusy(true);
    setError(null);
    try {
      await api(`/purchases/${p.id}/receive`, {
        method: "POST",
        body: { invoiceNumber: invoice.trim() || undefined, dueDate: isAdmin && dueDate ? dueDate : undefined, items: checked },
      });
      await onDone(`Compra #${p.id} recebida: estoque atualizado e conta a pagar gerada.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível receber");
      setBusy(false);
    }
  };

  return (
    <Modal title={`Receber compra #${p.id}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="muted small">Confira cada item: quanto chegou (0 = não veio), a validade e o lote. Entra no estoque e gera a conta a pagar.</p>
        <ul className="receive-list">
          {items.map((i) => {
            const r = rows[i.id]!;
            return (
              <li key={i.id}>
                <strong>
                  {i.ingredientName} <small className="muted">pedido: {qty(i.quantity, i.unit)}</small>
                </strong>
                <div className="receive-list__fields">
                  <label className="field">
                    <span>Chegou ({i.unit})</span>
                    <input inputMode="decimal" value={r.quantity} onChange={(e) => set(i.id, { quantity: e.target.value })} />
                  </label>
                  {isAdmin && (
                    <label className="field">
                      <span>Preço por {i.unit}</span>
                      <input inputMode="decimal" value={r.price} onChange={(e) => set(i.id, { price: e.target.value })} />
                    </label>
                  )}
                  <label className="field">
                    <span>Validade</span>
                    <input type="date" value={r.expiresAt} onChange={(e) => set(i.id, { expiresAt: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>Lote</span>
                    <input value={r.batchCode} maxLength={40} onChange={(e) => set(i.id, { batchCode: e.target.value })} />
                  </label>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="stock-panel__qty">
          <label className="field">
            <span>Nº da nota (opcional)</span>
            <input value={invoice} maxLength={40} onChange={(e) => setInvoice(e.target.value)} />
          </label>
          {isAdmin && (
            <label className="field">
              <span>Vencimento da conta (opcional)</span>
              <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </label>
          )}
        </div>
        <dl className="totals">
          <div className="totals__total">
            <dt>Total da nota</dt>
            <dd>{money(total)}</dd>
          </div>
        </dl>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Aguarde…" : "Confirmar recebimento"}
        </button>
      </form>
    </Modal>
  );
}

function CancelModal({ purchase: p, onClose, onDone }: { purchase: PurchaseOrder; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return setError("Informe o motivo.");
    setBusy(true);
    setError(null);
    try {
      await api(`/purchases/${p.id}/cancel`, { method: "POST", body: { reason: reason.trim() } });
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível cancelar");
      setBusy(false);
    }
  };
  return (
    <Modal title={`Cancelar compra #${p.id}?`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Motivo</span>
          <input value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} placeholder="ex.: fornecedor sem estoque" />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary btn--danger" disabled={busy}>
          {busy ? "Aguarde…" : "Cancelar compra"}
        </button>
      </form>
    </Modal>
  );
}
