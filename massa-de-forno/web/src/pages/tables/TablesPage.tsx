import { useCallback, useMemo, useState } from "react";
import { CheckCircle2, Plus, QrCode, Users, UtensilsCrossed } from "lucide-react";
import { api } from "../../api/client";
import type { Bill, RestaurantTable, TableStatus } from "../../api/types";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import { money, since } from "../../lib/format";
import { useNow, usePolling } from "../../lib/usePolling";
import { Modal } from "../../components/Modal";
import { TableQrPage } from "../TableQrPage";
import { TablePanel } from "./TablePanel";

export interface FloorData {
  tables: RestaurantTable[];
  bills: Bill[];
}

async function load(): Promise<FloorData> {
  const [tables, bills] = await Promise.all([
    api<RestaurantTable[]>("/tables"),
    api<Bill[]>("/bills", { query: { status: "aberta" } }),
  ]);
  return { tables: tables.sort((a, b) => a.number - b.number), bills };
}

export const STATUS_LABEL: Record<TableStatus, string> = {
  livre: "Livre",
  ocupada: "Ocupada",
  reservada: "Reservada",
  inativa: "Inativa",
};

const FILTERS: { value: TableStatus | ""; label: string }[] = [
  { value: "", label: "Todas" },
  { value: "livre", label: "Livres" },
  { value: "ocupada", label: "Ocupadas" },
  { value: "reservada", label: "Reservadas" },
  { value: "inativa", label: "Inativas" },
];

/** Conta aberta de cada mesa (a principal e as juntadas apontam para a mesma). */
export function billByTable(bills: Bill[]) {
  const map = new Map<number, Bill>();
  for (const b of bills) for (const t of b.tables) map.set(t.id, b);
  return map;
}

/** Mesas: o salão (status, conta, juntar/transferir...) e, para dono/gerente, os QR codes. */
export function TablesPage() {
  const { user } = useAuth();
  const isAdmin = can(user, ADMIN);
  const [view, setView] = useState<"salao" | "qr">("salao");
  const { data, error, refresh } = usePolling(load, 10_000);
  const now = useNow(30_000);
  const [filter, setFilter] = useState<TableStatus | "">("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const bills = useMemo(() => billByTable(data?.bills ?? []), [data]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { "": data?.tables.length ?? 0 };
    for (const t of data?.tables ?? []) c[t.status] = (c[t.status] ?? 0) + 1;
    return c;
  }, [data]);
  const shown = (data?.tables ?? []).filter((t) => !filter || t.status === filter);
  const selected = data?.tables.find((t) => t.id === selectedId) ?? null;

  const onDone = useCallback(
    async (message: string, nextTableId?: number | null) => {
      setDone(message);
      // Atualiza antes de trocar de mesa: o painel não mostra a mesa nova ainda como livre.
      const fresh = await refresh();
      // Sem dados novos, fecha o painel em vez de mostrar a mesa com dados velhos.
      if (nextTableId !== undefined) setSelectedId(fresh ? nextTableId : null);
    },
    [refresh],
  );

  if (view === "qr") {
    return (
      <div className="page">
        <TableQrPage viewSwitch={<ViewSwitch view={view} onChange={setView} />} />
      </div>
    );
  }

  return (
    <div className={`pos tables-page ${selected ? "pos--panel-open" : ""}`}>
      <div className="pos__main">
        <header className="page__head">
          <h1>
            <UtensilsCrossed size={24} aria-hidden /> Mesas
          </h1>
          {isAdmin && (
            <div className="tables-page__tools">
              <ViewSwitch view={view} onChange={setView} />
              <button type="button" className="btn btn--small" onClick={() => setCreating(true)}>
                <Plus size={16} aria-hidden /> Nova mesa
              </button>
            </div>
          )}
        </header>

        {done && (
          <p className="alert alert--ok alert--row" role="status">
            <CheckCircle2 size={18} aria-hidden />
            <span>{done}</span>
          </p>
        )}
        {error && (
          <p className="alert" role="alert">
            {data ? `Sem conexão (${error}). Mostrando as mesas carregadas antes.` : error}
          </p>
        )}

        <div className="chips-scroll" role="group" aria-label="Filtrar mesas">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" className="cat-tab" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.label} <span className="tab__count">{counts[f.value] ?? 0}</span>
            </button>
          ))}
        </div>

        {!data ? (
          <div className="skeleton skeleton--list" />
        ) : shown.length === 0 ? (
          <p className="card empty">Nenhuma mesa {filter ? STATUS_LABEL[filter as TableStatus].toLowerCase() : "cadastrada"}.</p>
        ) : (
          <ul className="floor">
            {shown.map((t) => {
              const bill = bills.get(t.id);
              const main = bill?.tables.find((x) => x.main);
              const joinedTo = bill && main && main.id !== t.id ? main.number : null;
              const others = bill?.tables.filter((x) => x.id !== t.id).map((x) => x.number) ?? [];
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    className={`floor-table floor-table--${t.status}`}
                    aria-pressed={selectedId === t.id}
                    onClick={() => {
                      setSelectedId(t.id);
                      setDone(null);
                    }}
                  >
                    <span className="floor-table__top">
                      <strong className="floor-table__number">{t.number}</strong>
                      <span className="floor-table__seats">
                        <Users size={13} aria-hidden /> {t.seats}
                      </span>
                    </span>
                    <span className="floor-table__status">{STATUS_LABEL[t.status]}</span>
                    {bill && joinedTo !== null ? (
                      <span className="floor-table__info">junto com a mesa {joinedTo}</span>
                    ) : bill ? (
                      <>
                        <span className="floor-table__info">
                          {bill.customerName ?? "Sem nome"} · {since(bill.openedAt, now)}
                          {others.length > 0 && ` · + mesa ${others.join(", ")}`}
                        </span>
                        <span className="floor-table__foot">
                          <strong>{money(bill.totals.remainingCents)}</strong>
                          {bill.pendingOrderIds.length > 0 && <span className="chip chip--warn">pedido em andamento</span>}
                        </span>
                      </>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="muted small">Verde = livre · laranja = ocupada · marrom = reservada · cinza = inativa.</p>
      </div>

      <div className="pos__panel">
        {selected && data ? (
          <TablePanel
            key={selected.id}
            table={selected}
            data={data}
            isAdmin={isAdmin}
            onDone={onDone}
            onSelect={setSelectedId}
            onClose={() => setSelectedId(null)}
          />
        ) : (
          <aside className="card pos-panel checkout-empty">
            <UtensilsCrossed size={32} aria-hidden />
            <p>Escolha uma mesa para abrir, ver a conta, juntar ou transferir.</p>
          </aside>
        )}
      </div>
      {selected && <div className="sheet-backdrop" onClick={() => setSelectedId(null)} />}

      {creating && (
        <NewTableModal
          existing={data?.tables.map((t) => t.number) ?? []}
          onClose={() => setCreating(false)}
          onCreated={async (t) => {
            setCreating(false);
            await onDone(`Mesa ${t.number} criada.`, t.id);
          }}
        />
      )}
    </div>
  );
}

function ViewSwitch({ view, onChange }: { view: "salao" | "qr"; onChange: (v: "salao" | "qr") => void }) {
  return (
    <div className="segmented segmented--2 tables-view-switch" role="group" aria-label="Ver">
      <button type="button" className="segmented__btn" aria-pressed={view === "salao"} onClick={() => onChange("salao")}>
        <UtensilsCrossed size={16} aria-hidden /> Salão
      </button>
      <button type="button" className="segmented__btn" aria-pressed={view === "qr"} onClick={() => onChange("qr")}>
        <QrCode size={16} aria-hidden /> QR codes
      </button>
    </div>
  );
}

function NewTableModal({
  existing,
  onClose,
  onCreated,
}: {
  existing: number[];
  onClose: () => void;
  onCreated: (t: RestaurantTable) => Promise<void>;
}) {
  const [number, setNumber] = useState(String((existing.length ? Math.max(...existing) : 0) + 1));
  const [seats, setSeats] = useState("4");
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
      await onCreated(await api<RestaurantTable>("/tables", { method: "POST", body: { number: n, seats: s } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível criar a mesa");
      setSaving(false);
    }
  };

  return (
    <Modal title="Nova mesa" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Número</span>
          <input inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <label className="field">
          <span>Lugares</span>
          <input inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value)} />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={saving}>
          Criar mesa
        </button>
      </form>
    </Modal>
  );
}
