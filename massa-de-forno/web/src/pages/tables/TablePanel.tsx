import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRightLeft,
  Banknote,
  Ban,
  CalendarClock,
  ClipboardList,
  Combine,
  FileText,
  Pencil,
  Split,
  Unlink,
  UserPlus,
  X,
} from "lucide-react";
import { api } from "../../api/client";
import type { Bill, RestaurantTable } from "../../api/types";
import { CASHIER, can, useAuth } from "../../auth/AuthContext";
import { Modal } from "../../components/Modal";
import { money } from "../../lib/format";
import { orderStatusLabel, orderStatusTone } from "../../lib/orders";
import { billByTable, STATUS_LABEL, type FloorData } from "./TablesPage";

type Done = (message: string, nextTableId?: number | null) => Promise<void>;

/** Painel de uma mesa: abrir, reservar, conta, comandas, juntar, transferir e dividir. */
export function TablePanel({
  table,
  data,
  isAdmin,
  onDone,
  onSelect,
  onClose,
}: {
  table: RestaurantTable;
  data: FloorData;
  isAdmin: boolean;
  onDone: Done;
  onSelect: (tableId: number) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const bill = billByTable(data.bills).get(table.id) ?? null;

  /** Roda uma ação da API; erro aparece no painel. */
  const run = async (fn: () => Promise<unknown>, message: string, nextTableId?: number | null): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onDone(message, nextTableId);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const setStatus = (status: "livre" | "reservada" | "inativa", message: string) =>
    run(() => api(`/tables/${table.id}/status`, { method: "POST", body: { status } }), message);

  return (
    <aside className="card pos-panel table-panel" aria-label={`Mesa ${table.number}`}>
      <header className="pos-panel__head">
        <h2>
          Mesa {table.number}{" "}
          <span className={`chip table-chip table-chip--${table.status}`}>{STATUS_LABEL[table.status]}</span>
        </h2>
        {isAdmin && !bill && (
          <button type="button" className="icon-btn icon-btn--ghost" aria-label="Editar mesa" onClick={() => setEditing(true)}>
            <Pencil size={16} />
          </button>
        )}
        <button type="button" className="icon-btn icon-btn--ghost pos-panel__close" onClick={onClose} aria-label="Fechar">
          <X size={18} />
        </button>
      </header>

      <div className="pos-panel__body">
        <p className="muted small">{table.seats} lugares</p>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        {bill ? (
          <BillView table={table} bill={bill} data={data} busy={busy} run={run} onSelect={onSelect} />
        ) : table.status === "inativa" ? (
          <section className="pos-section">
            <p>Mesa fora de uso: não aparece para abrir no PDV nem aceita pedido pelo QR code.</p>
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void setStatus("livre", `Mesa ${table.number} voltou a ficar livre.`)}>
              Reativar mesa
            </button>
          </section>
        ) : (
          <>
            <OpenForm table={table} busy={busy} run={run} />
            <section className="pos-section">
              <h3>Outras ações</h3>
              <div className="table-panel__actions">
                {table.status === "reservada" ? (
                  <button type="button" className="btn" disabled={busy} onClick={() => void setStatus("livre", `Reserva da mesa ${table.number} cancelada.`)}>
                    <Ban size={16} aria-hidden /> Cancelar reserva
                  </button>
                ) : (
                  <button type="button" className="btn" disabled={busy} onClick={() => void setStatus("reservada", `Mesa ${table.number} reservada.`)}>
                    <CalendarClock size={16} aria-hidden /> Reservar
                  </button>
                )}
                <button type="button" className="btn" disabled={busy} onClick={() => void setStatus("inativa", `Mesa ${table.number} fora de uso.`)}>
                  <Ban size={16} aria-hidden /> Tirar de uso
                </button>
              </div>
            </section>
          </>
        )}
      </div>

      {editing && (
        <EditTableModal
          table={table}
          existing={data.tables.filter((t) => t.id !== table.id).map((t) => t.number)}
          onClose={() => setEditing(false)}
          onSaved={async (t) => {
            setEditing(false);
            await onDone(`Mesa ${t.number} atualizada.`);
          }}
        />
      )}
    </aside>
  );
}

function OpenForm({
  table,
  busy,
  run,
}: {
  table: RestaurantTable;
  busy: boolean;
  run: (fn: () => Promise<unknown>, message: string) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  return (
    <form
      className="pos-section"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          () =>
            api(`/tables/${table.id}/open`, {
              method: "POST",
              body: { customerName: name.trim() || undefined, notes: notes.trim() || undefined },
            }),
          `Mesa ${table.number} aberta.`,
        );
      }}
    >
      <h3>{table.status === "reservada" ? "Clientes da reserva chegaram" : "Clientes sentaram"}</h3>
      <label className="field">
        <span>Nome (opcional)</span>
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="ex.: Família Souza" />
      </label>
      <label className="field">
        <span>Observação (opcional)</span>
        <input value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} placeholder="ex.: cadeirinha de bebê" />
      </label>
      <button type="submit" className="btn btn--primary" disabled={busy}>
        <UserPlus size={16} aria-hidden /> Abrir mesa
      </button>
      <p className="muted small">A conta também abre sozinha no primeiro pedido.</p>
    </form>
  );
}

type Picker = "juntar" | "transferir" | "dividir" | null;

function BillView({
  table,
  bill,
  data,
  busy,
  run,
  onSelect,
}: {
  table: RestaurantTable;
  bill: Bill;
  data: FloorData;
  busy: boolean;
  run: (fn: () => Promise<unknown>, message: string, nextTableId?: number | null) => Promise<boolean>;
  onSelect: (tableId: number) => void;
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [picker, setPicker] = useState<Picker>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [tabLabel, setTabLabel] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState("");
  const main = bill.tables.find((t) => t.main)!;
  const byTable = billByTable(data.bills);
  const nums = bill.tables.map((t) => t.number).join(" + ");
  const orders = bill.orders.filter((o) => o.status !== "cancelado");
  const tabs = bill.parts.filter((p) => p.tabId !== null);
  const canReceive = can(user, CASHIER);
  // Pedido sem itens (o garçom tirou tudo) não segura a mesa: a API cancela ao fechar.
  const empty = orders.every((o) => o.items.every((i) => i.status === "cancelado")) && bill.totals.paidCents === 0 && bill.totals.discountCents === 0;

  // Mesa juntada: a conta é da mesa principal.
  if (main.id !== table.id) {
    return (
      <section className="pos-section">
        <p>
          Esta mesa está <strong>junto com a mesa {main.number}</strong>: os pedidos dela caem na conta da mesa {main.number}.
        </p>
        <button type="button" className="btn btn--primary" onClick={() => onSelect(main.id)}>
          Ver a conta da mesa {main.number}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            void run(
              () => api(`/bills/${bill.id}/tables/${table.id}`, { method: "DELETE" }),
              `Mesa ${table.number} separada: o que era dela voltou para ela.`,
            )
          }
        >
          <Unlink size={16} aria-hidden /> Separar esta mesa
        </button>
      </section>
    );
  }

  return (
    <>
      <section className="pos-section">
        <div className="table-panel__who">
          {renaming ? (
            <form
              className="table-panel__rename"
              onSubmit={(e) => {
                e.preventDefault();
                if (busy) return;
                void run(
                  () => api(`/bills/${bill.id}`, { method: "PATCH", body: { customerName: newName.trim() || null } }),
                  newName.trim() ? `Mesa ${table.number} agora é "${newName.trim()}".` : `Mesa ${table.number} ficou sem nome.`,
                ).then((ok) => ok && setRenaming(false));
              }}
            >
              <input
                aria-label="Nome da mesa"
                value={newName}
                maxLength={60}
                autoFocus
                onChange={(e) => setNewName(e.target.value)}
                placeholder="ex.: Família Souza"
              />
              <button type="submit" className="btn btn--small btn--primary" disabled={busy}>
                Salvar
              </button>
              <button type="button" className="btn btn--small" onClick={() => setRenaming(false)}>
                Cancelar
              </button>
            </form>
          ) : (
            <span className="table-panel__name">
              <strong>{bill.customerName ?? "Sem nome"}</strong>
              <button
                type="button"
                className="icon-btn"
                aria-label="Editar o nome da mesa"
                title="Editar o nome da mesa"
                onClick={() => {
                  setNewName(bill.customerName ?? "");
                  setRenaming(true);
                }}
              >
                <Pencil size={14} aria-hidden />
              </button>
            </span>
          )}
          {bill.tables.length > 1 && <span className="muted small">Mesas {nums}</span>}
        </div>
        {bill.notes && <p className="table-panel__notes">{bill.notes}</p>}
        <div className="table-panel__actions">
          <button type="button" className="btn btn--primary" onClick={() => navigate(`/pedidos?mesa=${table.id}`)}>
            <ClipboardList size={16} aria-hidden /> Lançar pedido
          </button>
          {canReceive && (
            <button type="button" className="btn" onClick={() => navigate(`/caixa?conta=${bill.id}`)}>
              <Banknote size={16} aria-hidden /> Receber
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void api<string>(`/bills/${bill.id}/receipt`, { text: true }).then(setReceipt, () => setReceipt("Não foi possível gerar a pré-conta."))}
          >
            <FileText size={16} aria-hidden /> Pré-conta
          </button>
        </div>
      </section>

      <section className="pos-section">
        <h3>Pedidos ({orders.length})</h3>
        {orders.length === 0 ? (
          <p className="muted small">Nenhum pedido ainda.</p>
        ) : (
          <ul className="table-orders">
            {orders.map((o) => {
              const tab = tabs.find((p) => p.orderIds.includes(o.id));
              return (
                <li key={o.id}>
                  <div className="table-orders__head">
                    <strong>#{o.id}</strong>
                    <span className={`chip chip--${orderStatusTone(o)}`}>{orderStatusLabel(o)}</span>
                    {o.source === "cliente" && <span className="chip chip--info">QR</span>}
                    <span className="table-orders__total">{money(o.totals.totalCents)}</span>
                  </div>
                  {tabs.length > 0 && (
                    <label className="table-orders__tab">
                      <span className="muted small">Comanda</span>
                      <select
                        value={tab?.tabId ?? ""}
                        disabled={busy}
                        onChange={(e) => {
                          const tabId = e.target.value ? Number(e.target.value) : null;
                          const label = tabs.find((p) => p.tabId === tabId)?.label ?? "Geral";
                          void run(() => api(`/orders/${o.id}`, { method: "PATCH", body: { tabId } }), `Pedido #${o.id} foi para a comanda ${label}.`);
                        }}
                      >
                        <option value="">Geral (mesa)</option>
                        {tabs.map((p) => (
                          <option key={p.tabId} value={p.tabId!}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <p className="muted small">{o.items.filter((i) => i.status !== "cancelado").map((i) => `${i.quantity}× ${i.productName}`).join(", ")}</p>
                </li>
              );
            })}
          </ul>
        )}
        {bill.pendingOrderIds.length > 0 && (
          <p className="muted small">Pedidos ainda na cozinha ou não enviados: a conta só fecha quando tudo for entregue.</p>
        )}
      </section>

      <section className="pos-section">
        <h3>Comandas individuais</h3>
        {tabs.length > 0 && (
          <ul className="table-tabs">
            {tabs.map((p) => (
              <li key={p.tabId}>
                <span>{p.label}</span>
                <span className="muted small">{p.remainingCents === 0 && p.totalCents > 0 ? "paga" : `falta ${money(p.remainingCents)}`}</span>
              </li>
            ))}
          </ul>
        )}
        <form
          className="table-tabs__new"
          onSubmit={(e) => {
            e.preventDefault();
            const label = tabLabel.trim();
            if (!label) return;
            void run(() => api(`/bills/${bill.id}/tabs`, { method: "POST", body: { label } }), `Comanda "${label}" criada na mesa ${table.number}.`).then((ok) =>
              ok ? setTabLabel("") : undefined,
            );
          }}
        >
          <input aria-label="Nome da nova comanda" value={tabLabel} maxLength={40} onChange={(e) => setTabLabel(e.target.value)} placeholder="Nome (ex.: João)" />
          <button type="submit" className="btn btn--small" disabled={busy || !tabLabel.trim()}>
            Criar
          </button>
        </form>
        <p className="muted small">Escolha em cada pedido acima de quem ele é; no caixa, cada um paga a sua comanda.</p>
      </section>

      <section className="pos-section table-panel__totals">
        <Row label="Subtotal" value={money(bill.totals.subtotalCents)} />
        <Row label={`Taxa de serviço (${bill.serviceFeePercent}%)`} value={money(bill.totals.serviceFeeCents)} />
        {bill.totals.discountCents > 0 && <Row label="Desconto" value={`− ${money(bill.totals.discountCents)}`} />}
        {bill.totals.paidCents > 0 && <Row label="Já pago" value={money(bill.totals.paidCents)} />}
        <Row label={<strong>Falta pagar</strong>} value={<strong>{money(bill.totals.remainingCents)}</strong>} />
      </section>

      <section className="pos-section">
        <h3>Mesas</h3>
        <div className="table-panel__actions">
          <button type="button" className="btn" disabled={busy} onClick={() => setPicker("juntar")}>
            <Combine size={16} aria-hidden /> Juntar mesa
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => setPicker("transferir")}>
            <ArrowRightLeft size={16} aria-hidden /> Trocar de mesa
          </button>
          <button type="button" className="btn" disabled={busy || orders.length < 2} onClick={() => setPicker("dividir")}>
            <Split size={16} aria-hidden /> Dividir a mesa
          </button>
        </div>
        {bill.tables.length > 1 && (
          <ul className="table-tabs">
            {bill.tables
              .filter((t) => !t.main)
              .map((t) => (
                <li key={t.id}>
                  <span>Mesa {t.number} (juntada)</span>
                  <button
                    type="button"
                    className="btn btn--small"
                    disabled={busy}
                    onClick={() =>
                      void run(() => api(`/bills/${bill.id}/tables/${t.id}`, { method: "DELETE" }), `Mesa ${t.number} separada: o que era dela voltou para ela.`)
                    }
                  >
                    <Unlink size={14} aria-hidden /> Separar
                  </button>
                </li>
              ))}
          </ul>
        )}
        {empty && canReceive && (
          <button
            type="button"
            className="btn btn--ghost"
            disabled={busy}
            onClick={() =>
              void run(() => api(`/bills/${bill.id}/close`, { method: "POST", body: { payments: [] } }), `Mesa ${table.number} liberada (conta sem pedidos).`)
            }
          >
            Liberar mesa (ninguém pediu)
          </button>
        )}
      </section>

      {picker === "juntar" && (
        <TablePicker
          title={`Juntar à mesa ${table.number}`}
          hint="Mesa livre passa a fazer parte desta conta. Mesa ocupada: a conta dela é unida a esta (pedidos, comandas e pagamentos vêm junto)."
          tables={data.tables.filter((t) => {
            if (bill.tables.some((b) => b.id === t.id)) return false;
            if (t.status === "livre" || t.status === "reservada") return true;
            // Ocupada: só a mesa principal da conta dela (juntar uma mesa juntada traria a conta inteira de outra mesa).
            const other = byTable.get(t.id);
            return t.status === "ocupada" && other?.tables.find((x) => x.main)?.id === t.id;
          })}
          onClose={() => setPicker(null)}
          onPick={(t) => {
            setPicker(null);
            void run(
              () => api(`/bills/${bill.id}/tables`, { method: "POST", body: { tableId: t.id } }),
              t.status === "ocupada" ? `Conta da mesa ${t.number} unida à da mesa ${table.number}.` : `Mesa ${t.number} juntada à mesa ${table.number}.`,
            );
          }}
        />
      )}
      {picker === "transferir" && (
        <TablePicker
          title={`Levar a conta da mesa ${table.number} para`}
          hint="Os clientes mudaram de lugar: a conta inteira vai para a mesa livre escolhida."
          tables={data.tables.filter((t) => t.status === "livre")}
          onClose={() => setPicker(null)}
          onPick={(t) => {
            setPicker(null);
            void run(
              () => api(`/bills/${bill.id}/transfer`, { method: "POST", body: { toTableId: t.id } }),
              `Conta transferida da mesa ${table.number} para a mesa ${t.number}.`,
              t.id,
            );
          }}
        />
      )}
      {picker === "dividir" && (
        <SplitModal
          table={table}
          bill={bill}
          tables={data.tables.filter((t) => !bill.tables.some((b) => b.id === t.id) && (t.status === "livre" || t.status === "ocupada"))}
          onClose={() => setPicker(null)}
          onSplit={(orderIds, to) => {
            setPicker(null);
            void run(
              () => api(`/bills/${bill.id}/move-orders`, { method: "POST", body: { orderIds, toTableId: to.id } }),
              `${orderIds.length === 1 ? "Pedido levado" : `${orderIds.length} pedidos levados`} para a conta da mesa ${to.number}.`,
            );
          }}
        />
      )}
      {receipt !== null && (
        <Modal title="Pré-conta" onClose={() => setReceipt(null)}>
          <pre className="receipt">{receipt}</pre>
        </Modal>
      )}
    </>
  );
}

function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="total-row">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function TablePicker({
  title,
  hint,
  tables,
  onClose,
  onPick,
}: {
  title: string;
  hint: string;
  tables: RestaurantTable[];
  onClose: () => void;
  onPick: (t: RestaurantTable) => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="form">
        <p className="muted small">{hint}</p>
        {tables.length === 0 ? (
          <p className="empty">Nenhuma mesa disponível para isso agora.</p>
        ) : (
          <div className="table-picker table-picker--big">
            {tables.map((t) => (
              <button key={t.id} type="button" className={`table-pick table-pick--${t.status}`} onClick={() => onPick(t)} aria-label={`Mesa ${t.number} (${STATUS_LABEL[t.status].toLowerCase()})`}>
                {t.number}
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function SplitModal({
  table,
  bill,
  tables,
  onClose,
  onSplit,
}: {
  table: RestaurantTable;
  bill: Bill;
  tables: RestaurantTable[];
  onClose: () => void;
  onSplit: (orderIds: number[], to: RestaurantTable) => void;
}) {
  const orders = bill.orders.filter((o) => o.status !== "cancelado");
  const [chosen, setChosen] = useState<number[]>([]);
  const [to, setTo] = useState<RestaurantTable | null>(null);
  const all = chosen.length === orders.length;
  return (
    <Modal title={`Dividir a mesa ${table.number}`} onClose={onClose}>
      <div className="form">
        <p className="muted small">Escolha os pedidos que vão para a conta de outra mesa (para pagarem separado).</p>
        <ul className="split-orders">
          {orders.map((o) => (
            <li key={o.id}>
              <label>
                <input
                  type="checkbox"
                  checked={chosen.includes(o.id)}
                  onChange={(e) => setChosen((c) => (e.target.checked ? [...c, o.id] : c.filter((x) => x !== o.id)))}
                />
                <span>
                  <strong>#{o.id}</strong> {o.items.filter((i) => i.status !== "cancelado").map((i) => `${i.quantity}× ${i.productName}`).join(", ")}
                </span>
                <span>{money(o.totals.totalCents)}</span>
              </label>
            </li>
          ))}
        </ul>
        <span className="field__label">Para a mesa</span>
        {tables.length === 0 ? (
          <p className="empty">Nenhuma mesa livre ou ocupada para receber os pedidos.</p>
        ) : (
          <div className="table-picker table-picker--big" role="group" aria-label="Mesa de destino">
            {tables.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`table-pick table-pick--${t.status}`}
                aria-pressed={to?.id === t.id}
                onClick={() => setTo(t)}
                aria-label={`Mesa ${t.number} (${STATUS_LABEL[t.status].toLowerCase()})`}
              >
                {t.number}
              </button>
            ))}
          </div>
        )}
        {all && <p className="alert">Deixe ao menos um pedido nesta mesa (para levar tudo, use "Trocar de mesa").</p>}
        <button type="button" className="btn btn--primary" disabled={!chosen.length || !to || all} onClick={() => to && onSplit(chosen, to)}>
          Levar {chosen.length || ""} {chosen.length === 1 ? "pedido" : "pedidos"}
          {to ? ` para a mesa ${to.number}` : ""}
        </button>
      </div>
    </Modal>
  );
}

function EditTableModal({
  table,
  existing,
  onClose,
  onSaved,
}: {
  table: RestaurantTable;
  existing: number[];
  onClose: () => void;
  onSaved: (t: RestaurantTable) => Promise<void>;
}) {
  const [number, setNumber] = useState(String(table.number));
  const [seats, setSeats] = useState(String(table.seats));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(number);
    const s = Number(seats);
    if (!Number.isInteger(n) || n < 1) return setError("Número da mesa inválido.");
    if (!Number.isInteger(s) || s < 1) return setError("Informe quantos lugares a mesa tem.");
    if (existing.includes(n)) return setError(`Já existe a mesa ${n}.`);
    setSaving(true);
    setError(null);
    try {
      await onSaved(await api<RestaurantTable>(`/tables/${table.id}`, { method: "PATCH", body: { number: n, seats: s } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar");
      setSaving(false);
    }
  };
  return (
    <Modal title={`Editar mesa ${table.number}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Número</span>
          <input inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <label className="field">
          <span>Lugares</span>
          <input inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value)} />
        </label>
        <p className="muted small">Mudar o número não troca o QR code: o impresso continua valendo para esta mesa.</p>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={saving}>
          Salvar
        </button>
      </form>
    </Modal>
  );
}
