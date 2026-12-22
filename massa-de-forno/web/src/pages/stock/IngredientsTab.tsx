import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Package, Pencil, Plus, Search, X } from "lucide-react";
import { api } from "../../api/client";
import type { Batch, Ingredient, IngredientMovement, Supplier } from "../../api/types";
import { money } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { IngredientModal } from "./IngredientModal";
import { brDate, daysUntil, expiryLabel, MOVEMENT_LABEL, parseQty, qty } from "./stock";

interface Data {
  ingredients: Ingredient[];
  suppliers: Supplier[];
}

async function load(): Promise<Data> {
  const [ingredients, suppliers] = await Promise.all([api<Ingredient[]>("/ingredients"), api<Supplier[]>("/suppliers")]);
  return { ingredients: ingredients.sort((a, b) => a.name.localeCompare(b.name, "pt-BR")), suppliers };
}

type Filter = "todos" | "baixo" | "vencendo";

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Vence em até 7 dias (ou já venceu). */
const expiringSoon = (i: Ingredient) => i.nextExpiry !== null && daysUntil(i.nextExpiry) <= 7;

export function IngredientsTab({ isAdmin, switcher }: { isAdmin: boolean; switcher: ReactNode }) {
  const { data, error, refresh } = usePolling(load, 30_000);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("todos");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [editing, setEditing] = useState<Ingredient | "novo" | null>(null);

  const list = data?.ingredients ?? [];
  const counts = { todos: list.length, baixo: list.filter((i) => i.lowStock).length, vencendo: list.filter(expiringSoon).length };
  const shown = list.filter(
    (i) =>
      (filter === "todos" || (filter === "baixo" ? i.lowStock : expiringSoon(i))) && (!q.trim() || norm(i.name).includes(norm(q.trim()))),
  );
  const selected = list.find((i) => i.id === selectedId) ?? null;
  const supplierName = (id: number | null) => data?.suppliers.find((s) => s.id === id)?.name ?? null;

  const onDone = useCallback(
    async (message: string) => {
      setDone(message);
      await refresh();
    },
    [refresh],
  );

  return (
    <div className={`pos stock-page ${selected ? "pos--panel-open" : ""}`}>
      <div className="pos__main">
        <header className="page__head">
          <h1>
            <Package size={24} aria-hidden /> Estoque
          </h1>
          <div className="tables-page__tools">
            {switcher}
            {isAdmin && (
              <button type="button" className="btn btn--small" onClick={() => setEditing("novo")}>
                <Plus size={16} aria-hidden /> Novo insumo
              </button>
            )}
          </div>
        </header>

        {done && (
          <p className="alert alert--ok alert--row" role="status">
            <CheckCircle2 size={18} aria-hidden />
            <span>{done}</span>
          </p>
        )}
        {error && (
          <p className="alert" role="alert">
            {data ? `Sem conexão (${error}). Mostrando o estoque carregado antes.` : error}
          </p>
        )}

        <div className="stock-filters">
          <label className="search pos-menu__search">
            <Search size={18} aria-hidden />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar insumo" aria-label="Buscar insumo" />
          </label>
          <div className="chips-scroll" role="group" aria-label="Filtrar insumos">
            {(
              [
                ["todos", "Todos"],
                ["baixo", "Abaixo do mínimo"],
                ["vencendo", "Vencendo"],
              ] as const
            ).map(([value, label]) => (
              <button key={value} type="button" className="cat-tab" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {label} <span className="tab__count">{counts[value]}</span>
              </button>
            ))}
          </div>
        </div>

        <section className="card list-card">
          {!data ? (
            <div className="skeleton skeleton--list" />
          ) : shown.length === 0 ? (
            <p className="empty">{list.length === 0 ? "Nenhum insumo cadastrado." : "Nenhum insumo com esse filtro."}</p>
          ) : (
            <ul className="stock-list">
              {shown.map((i) => {
                const pct = i.minStock > 0 ? Math.min(100, Math.max(0, (i.stockQuantity / (i.maxStock ?? i.minStock * 2)) * 100)) : 100;
                const days = i.nextExpiry ? daysUntil(i.nextExpiry) : null;
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      className="stock-row"
                      aria-pressed={selectedId === i.id}
                      onClick={() => {
                        setSelectedId(i.id);
                        setDone(null);
                      }}
                    >
                      <span className="stock-row__main">
                        <strong>{i.name}</strong>
                        <small className="muted">
                          mínimo {qty(i.minStock, i.unit)} · {money(i.costPerUnitCents)}/{i.unit}
                          {days !== null && ` · ${expiryLabel(days)}`}
                        </small>
                        <span className="stock-bar" aria-hidden>
                          <span className={`stock-bar__fill ${i.lowStock ? "stock-bar__fill--low" : ""}`} style={{ width: `${pct}%` }} />
                        </span>
                      </span>
                      <span className="stock-row__qty">
                        <strong className={i.stockQuantity < 0 ? "text-danger" : ""}>{qty(i.stockQuantity, i.unit)}</strong>
                        {i.stockQuantity < 0 ? (
                          <span className="chip chip--danger">negativo</span>
                        ) : i.lowStock ? (
                          <span className="chip chip--warn">abaixo do mínimo</span>
                        ) : days !== null && days <= 7 ? (
                          <span className={`chip ${days < 0 ? "chip--danger" : "chip--warn"}`}>{days < 0 ? "lote vencido" : "vencendo"}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <div className="pos__panel">
        {selected ? (
          <IngredientPanel
            key={selected.id}
            ingredient={selected}
            supplierName={supplierName(selected.preferredSupplierId)}
            isAdmin={isAdmin}
            onEdit={() => setEditing(selected)}
            onDone={onDone}
            onClose={() => setSelectedId(null)}
          />
        ) : (
          <aside className="card pos-panel checkout-empty">
            <Package size={32} aria-hidden />
            <p>Escolha um insumo para dar entrada, saída, contar o estoque ou ver o histórico.</p>
          </aside>
        )}
      </div>
      {selected && <div className="sheet-backdrop" onClick={() => setSelectedId(null)} />}

      {editing && data && (
        <IngredientModal
          ingredient={editing === "novo" ? null : editing}
          suppliers={data.suppliers}
          onClose={() => setEditing(null)}
          onPartial={() => void refresh()}
          onSaved={async (ing, created) => {
            setEditing(null);
            if (created) setSelectedId(ing.id);
            await onDone(created ? `Insumo "${ing.name}" cadastrado.` : `Insumo "${ing.name}" atualizado.`);
          }}
        />
      )}
    </div>
  );
}

type MoveType = "entrada" | "saida" | "ajuste";

const STANDARD_SMALL: Record<string, string> = { kg: "g", l: "ml" };

const SAIDA_REASONS = ["Quebra/perda", "Vencido", "Consumo interno", "Devolução ao fornecedor"];

/** Unidades aceitas no lançamento: a do estoque, as convertidas (kg↔g, l↔ml) e as de compra. */
function unitOptions(i: Ingredient) {
  const extra: Record<string, string[]> = { kg: ["g"], g: ["kg"], l: ["ml"], ml: ["l"] };
  return [i.unit, ...(extra[i.unit] ?? []), ...i.units.map((u) => u.name)];
}

function IngredientPanel({
  ingredient: i,
  supplierName,
  isAdmin,
  onEdit,
  onDone,
  onClose,
}: {
  ingredient: Ingredient;
  supplierName: string | null;
  isAdmin: boolean;
  onEdit: () => void;
  onDone: (message: string) => Promise<void>;
  onClose: () => void;
}) {
  const [type, setType] = useState<MoveType>("entrada");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState(i.purchaseUnit ?? i.unit);
  const [price, setPrice] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [batchCode, setBatchCode] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<{ movements: IngredientMovement[]; batches: Batch[]; failed?: boolean } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([api<IngredientMovement[]>(`/ingredients/${i.id}/movements`), api<Batch[]>(`/ingredients/${i.id}/batches`)])
      .then(([movements, batches]) => alive && setHistory({ movements: movements.slice(0, 30), batches }))
      .catch(() => alive && setHistory({ movements: [], batches: [], failed: true }));
    return () => {
      alive = false;
    };
  }, [i.id, version]);

  const units = useMemo(() => [...new Set(unitOptions(i))], [i]);
  // Unidade removida numa edição do insumo: volta para a padrão.
  const effectiveUnit = type === "ajuste" ? i.unit : units.includes(unit) ? unit : i.unit;
  // g de um insumo em kg (ml de l): o preço é pedido por kg (l), para não arredondar centavos por grama.
  const smallUnit = effectiveUnit !== i.unit && STANDARD_SMALL[i.unit] === effectiveUnit;
  const priceUnit = smallUnit ? i.unit : effectiveUnit;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = parseQty(amount);
    if (n === null || (type !== "ajuste" && n === 0)) return setError(type === "ajuste" ? "Informe quanto tem (pode ser 0)." : "Informe a quantidade.");
    let costPerUnitCents: number | undefined;
    if (type === "entrada" && price.trim()) {
      const p = parseQty(price);
      if (p === null) return setError("Preço inválido.");
      costPerUnitCents = Math.round(p * 100);
    }
    // Com preço em g/ml, manda a quantidade já na unidade de estoque (o preço está por kg/l).
    const sendInStock = smallUnit && costPerUnitCents !== undefined;
    setBusy(true);
    setError(null);
    try {
      await api(`/ingredients/${i.id}/movements`, {
        method: "POST",
        body: {
          type,
          quantity: sendInStock ? n / 1000 : n,
          unit: sendInStock || effectiveUnit === i.unit ? undefined : effectiveUnit,
          reason: reason.trim() || undefined,
          costPerUnitCents,
          expiresAt: type === "entrada" && expiresAt ? expiresAt : undefined,
          batchCode: type === "entrada" && batchCode.trim() ? batchCode.trim() : undefined,
        },
      });
      setAmount("");
      setPrice("");
      setExpiresAt("");
      setBatchCode("");
      setReason("");
      setVersion((v) => v + 1);
      await onDone(
        type === "entrada"
          ? `Entrada de ${qty(n, effectiveUnit)} de ${i.name}.`
          : type === "saida"
            ? `Saída de ${qty(n, effectiveUnit)} de ${i.name}.`
            : `Contagem de ${i.name}: ${qty(n, i.unit)}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível registrar");
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="card pos-panel stock-panel" aria-label={i.name}>
      <header className="pos-panel__head">
        <h2>{i.name}</h2>
        {isAdmin && (
          <button type="button" className="icon-btn icon-btn--ghost" aria-label="Editar insumo" onClick={onEdit}>
            <Pencil size={16} />
          </button>
        )}
        <button type="button" className="icon-btn icon-btn--ghost pos-panel__close" onClick={onClose} aria-label="Fechar">
          <X size={18} />
        </button>
      </header>

      <div className="pos-panel__body">
        <div className="stock-panel__stock">
          <strong className={i.stockQuantity < 0 ? "text-danger" : ""}>{qty(i.stockQuantity, i.unit)}</strong>
          <span className="muted small">
            mínimo {qty(i.minStock, i.unit)}
            {i.maxStock !== null && ` · ideal ${qty(i.maxStock, i.unit)}`} · custo {money(i.costPerUnitCents)}/{i.unit}
            {supplierName && ` · fornecedor: ${supplierName}`}
          </span>
          {i.stockQuantity < 0 && (
            <p className="alert alert--row">
              <AlertTriangle size={16} aria-hidden />
              <span>Vendeu mais do que o estoque registrado: faça uma contagem para corrigir.</span>
            </p>
          )}
        </div>

        <form className="pos-section" onSubmit={submit}>
          <div className="segmented" role="group" aria-label="Tipo de lançamento">
            {(["entrada", "saida", "ajuste"] as const).map((t) => (
              <button
                key={t}
                type="button"
                className="segmented__btn"
                aria-pressed={type === t}
                onClick={() => {
                  setType(t);
                  // Entrada sugere a unidade de compra; saída volta para a de estoque (evita tirar 1 saco achando que é 1 kg).
                  setUnit(t === "entrada" ? (i.purchaseUnit ?? i.unit) : i.unit);
                  setError(null);
                }}
              >
                {MOVEMENT_LABEL[t]}
              </button>
            ))}
          </div>
          <p className="muted small">
            {type === "entrada"
              ? "Chegou mercadoria fora de um pedido de compra. Cria um lote."
              : type === "saida"
                ? "Perda, quebra, vencido... Sai do lote que vence antes."
                : "Inventário: informe quanto tem de fato; o sistema acerta a diferença."}
          </p>
          <div className="stock-panel__qty">
            <label className="field">
              <span>{type === "ajuste" ? "Quanto tem agora" : "Quantidade"}</span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
            </label>
            <label className="field">
              <span>Unidade</span>
              <select value={effectiveUnit} disabled={type === "ajuste"} onChange={(e) => setUnit(e.target.value)}>
                {units.map((u) => (
                  <option key={u} value={u}>
                    {u}
                    {i.units.find((x) => x.name === u) ? ` (${qty(i.units.find((x) => x.name === u)!.factor, i.unit)})` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {type === "entrada" && (
            <>
              <label className="field">
                <span>Preço por {priceUnit} (opcional, atualiza o custo)</span>
                <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="R$ 0,00" />
              </label>
              <div className="stock-panel__qty">
                <label className="field">
                  <span>Validade (opcional)</span>
                  <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
                </label>
                <label className="field">
                  <span>Lote (opcional)</span>
                  <input value={batchCode} maxLength={40} onChange={(e) => setBatchCode(e.target.value)} />
                </label>
              </div>
            </>
          )}
          {type === "saida" && (
            <div className="chips-scroll" role="group" aria-label="Motivo">
              {SAIDA_REASONS.map((r) => (
                <button key={r} type="button" className="cat-tab" aria-pressed={reason === r} onClick={() => setReason(reason === r ? "" : r)}>
                  {r}
                </button>
              ))}
            </div>
          )}
          <label className="field">
            <span>{type === "saida" ? "Motivo" : "Observação (opcional)"}</span>
            <input value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} />
          </label>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? "Aguarde…" : type === "entrada" ? "Dar entrada" : type === "saida" ? "Dar saída" : "Salvar contagem"}
          </button>
        </form>

        <section className="pos-section">
          <h3>Lotes com saldo</h3>
          {!history ? (
            <div className="skeleton skeleton--list" />
          ) : history.failed ? (
            <p className="muted small">Não foi possível carregar os lotes e o histórico. Feche e abra o insumo de novo.</p>
          ) : history.batches.length === 0 ? (
            <p className="muted small">Nenhum lote com saldo.</p>
          ) : (
            <ul className="stock-history">
              {history.batches.map((b) => (
                <li key={b.id}>
                  <span>
                    {b.code ? `Lote ${b.code}` : `Lote #${b.id}`}
                    <small className="muted"> · {b.expiresAt ? `${brDate(b.expiresAt)} (${expiryLabel(b.daysToExpire)})` : "sem validade"}</small>
                  </span>
                  <strong className={b.expired ? "text-danger" : ""}>{qty(b.remaining, b.unit)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="pos-section">
          <h3>Últimas movimentações</h3>
          {!history || history.failed ? null : history.movements.length === 0 ? (
            <p className="muted small">Nada registrado ainda.</p>
          ) : (
            <ul className="stock-history">
              {history.movements.map((m) => (
                <li key={m.id}>
                  <span>
                    {MOVEMENT_LABEL[m.type] ?? m.type}
                    {m.orderId ? ` · pedido #${m.orderId}` : m.purchaseOrderId ? ` · compra #${m.purchaseOrderId}` : ""}
                    <small className="muted">
                      {" "}
                      · {new Date(m.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      {m.reason && ` · ${m.reason}`}
                    </small>
                  </span>
                  <strong className={m.quantity < 0 ? "text-danger" : "text-ok"}>
                    {m.quantity > 0 ? "+" : ""}
                    {qty(m.quantity, i.unit)}
                  </strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}
