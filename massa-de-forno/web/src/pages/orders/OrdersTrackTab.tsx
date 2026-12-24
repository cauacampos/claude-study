import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BellRing, CheckCircle2, ChefHat, Clock, HandCoins, Search, UtensilsCrossed } from "lucide-react";
import { api } from "../../api/client";
import type { Order, OrderType, RestaurantTable } from "../../api/types";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import { isoDate, money, since } from "../../lib/format";
import { isInKitchen, isWaitingCustomerOrder, orderStatusLabel, orderStatusTone } from "../../lib/orders";
import { useNow, usePolling } from "../../lib/usePolling";
import { orderCode } from "../dashboard-data";
import { RESTAURANT_TZ, restaurantNow } from "../reports/period";
import { itemProgress, orderTitle } from "./order-view";
import { OrderDetailModal } from "./OrderDetailModal";

type Filter = "ativos" | "confirmar" | "cozinha" | "prontos" | "aguardando" | "fechados" | "cancelados" | "todos";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "ativos", label: "Em andamento" },
  { value: "confirmar", label: "A confirmar" },
  { value: "cozinha", label: "Na cozinha" },
  { value: "prontos", label: "Prontos" },
  { value: "aguardando", label: "Aguardando pagamento" },
  { value: "fechados", label: "Pagos" },
  { value: "cancelados", label: "Cancelados" },
  { value: "todos", label: "Todos do dia" },
];

const TYPES: { value: OrderType | ""; label: string }[] = [
  { value: "", label: "Todos" },
  { value: "mesa", label: "Mesa" },
  { value: "balcao", label: "Balcão" },
  { value: "delivery", label: "Delivery" },
];

const time = new Intl.DateTimeFormat("pt-BR", { timeZone: RESTAURANT_TZ, hour: "2-digit", minute: "2-digit" });

/** Acompanhar: todos os pedidos lançados, com filtros, resumo e o detalhe de cada um. */
export function OrdersTrackTab() {
  const { user } = useAuth();
  const isAdmin = can(user, ADMIN);
  const now = useNow(30_000);
  const today = isoDate(restaurantNow(now));
  const [filter, setFilter] = useState<Filter>("ativos");
  const [type, setType] = useState<OrderType | "">("");
  // Quem não é gestão só vê o dia de hoje (a API corta o resto): sem escolha de data.
  const [day, setDay] = useState<string | null>(null);
  const date = isAdmin && day ? day : today;
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const live = usePolling(
    useCallback(async () => {
      const [active, ofDay, tables] = await Promise.all([
        api<Order[]>("/orders", { query: { status: "ativos" } }),
        usesDay(filter)
          ? api<Order[]>("/orders", { query: filter === "todos" ? { date } : { closedDate: date } })
          : Promise.resolve(null),
        api<RestaurantTable[]>("/tables"),
      ]);
      return { active, ofDay, tables, key: `${filter}|${date}` };
    }, [filter, date]),
    15_000,
  );
  // Trocou o filtro ou o dia: busca já (o polling só repete a cada 15 s).
  const { refresh } = live;
  useEffect(() => {
    void refresh();
  }, [filter, date, refresh]);
  // Celular: o filtro escolhido pelo cartão pode estar fora da faixa. Rola só a faixa, não a página.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strip.current;
    const active = el?.querySelector('[aria-pressed="true"]');
    if (!el || !active) return;
    const [box, btn] = [el.getBoundingClientRect(), active.getBoundingClientRect()];
    el.scrollLeft += btn.left + btn.width / 2 - (box.left + box.width / 2);
  }, [filter]);
  // Resposta de outro filtro/dia (a troca ainda não chegou): não mostra a lista velha como nova.
  const fresh = live.data && live.data.key === `${filter}|${date}` ? live.data : null;
  const numberOf = useMemo(() => new Map((live.data?.tables ?? []).map((t) => [t.id, t.number])), [live.data?.tables]);

  const summary = useMemo(() => {
    const a = live.data?.active ?? [];
    return {
      waiting: a.filter(isWaitingCustomerOrder).length,
      cooking: a.filter(isInKitchen).length,
      ready: a.filter((o) => o.status === "pronto").length,
      awaiting: a.filter((o) => o.status === "entregue").length,
    };
  }, [live.data?.active]);

  const list = useMemo(() => {
    if (!fresh) return null;
    let base: Order[];
    if (filter === "ativos") base = fresh.active;
    else if (filter === "confirmar") base = fresh.active.filter(isWaitingCustomerOrder);
    else if (filter === "cozinha") base = fresh.active.filter(isInKitchen);
    else if (filter === "prontos") base = fresh.active.filter((o) => o.status === "pronto");
    else if (filter === "aguardando") base = fresh.active.filter((o) => o.status === "entregue");
    else {
      const d = fresh.ofDay ?? [];
      base =
        filter === "fechados"
            ? d.filter((o) => o.status === "fechado")
            : filter === "cancelados"
              ? d.filter((o) => o.status === "cancelado")
              : d;
    }
    const term = q.trim().toLowerCase().replace(/^#/, "");
    return base
      .filter((o) => !type || o.type === type)
      .filter((o) => {
        if (!term) return true;
        const n = o.tableId ? numberOf.get(o.tableId) : undefined;
        const hay = [
          String(o.id),
          orderCode(o, n),
          o.customerName ?? "",
          n !== undefined ? `mesa ${n}` : "",
          ...o.items.map((i) => i.productName),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(term);
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [fresh, filter, type, q, numberOf]);

  return (
    <div className="page track-page">
      <header className="page__head">
        <h1>
          <UtensilsCrossed size={24} aria-hidden /> Pedidos
        </h1>
        <span className="muted small">
          {live.updatedAt ? `Atualizado às ${time.format(live.updatedAt)}` : "Carregando…"}
        </span>
      </header>

      <div className="kpis track-kpis">
        <button type="button" className="kpi kpi--button" aria-pressed={filter === "confirmar"} onClick={() => setFilter("confirmar")}>
          <span className="kpi__icon tone-blue" aria-hidden>
            <BellRing size={20} />
          </span>
          <span className="kpi__body">
            <span className="kpi__label">A confirmar</span>
            <strong className="kpi__value">{live.data ? summary.waiting : "…"}</strong>
          </span>
        </button>
        <button type="button" className="kpi kpi--button" aria-pressed={filter === "cozinha"} onClick={() => setFilter("cozinha")}>
          <span className="kpi__icon tone-orange" aria-hidden>
            <ChefHat size={20} />
          </span>
          <span className="kpi__body">
            <span className="kpi__label">Na cozinha</span>
            <strong className="kpi__value">{live.data ? summary.cooking : "…"}</strong>
          </span>
        </button>
        <button type="button" className="kpi kpi--button" aria-pressed={filter === "prontos"} onClick={() => setFilter("prontos")}>
          <span className="kpi__icon tone-green" aria-hidden>
            <Clock size={20} />
          </span>
          <span className="kpi__body">
            <span className="kpi__label">Prontos para entregar</span>
            <strong className="kpi__value">{live.data ? summary.ready : "…"}</strong>
          </span>
        </button>
        <button type="button" className="kpi kpi--button" aria-pressed={filter === "aguardando"} onClick={() => setFilter("aguardando")}>
          <span className="kpi__icon tone-red" aria-hidden>
            <HandCoins size={20} />
          </span>
          <span className="kpi__body">
            <span className="kpi__label">Aguardando pagamento</span>
            <strong className="kpi__value">{live.data ? summary.awaiting : "…"}</strong>
          </span>
        </button>
      </div>

      {done && (
        <p className="alert alert--ok alert--row" role="status">
          <CheckCircle2 size={18} aria-hidden />
          <span>{done}</span>
        </p>
      )}
      {live.error && live.data && (
        <p className="alert" role="alert">
          Sem conexão: mostrando a última lista ({live.error}).
        </p>
      )}

      <section className="card track-filters" aria-label="Filtros">
        <div className="chips-scroll" role="group" aria-label="Situação" ref={strip}>
          {FILTERS.map((f) => (
            <button key={f.value} type="button" className="cat-tab" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="track-filters__row">
          <label className="field track-filters__search">
            <span className="sr-only">Buscar</span>
            <span className="field__group">
              <Search size={16} aria-hidden />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Número, cliente, mesa ou prato"
                aria-label="Buscar pedido"
              />
            </span>
          </label>
          <label className="field">
            <span>Tipo</span>
            <select value={type} onChange={(e) => setType(e.target.value as OrderType | "")}>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          {isAdmin && usesDay(filter) && (
            <label className="field">
              <span>Dia</span>
              <input type="date" value={date} max={today} onChange={(e) => setDay(e.target.value || null)} />
            </label>
          )}
        </div>
        {filter === "confirmar" && (
          <p className="muted small">A cozinha ainda não vê estes pedidos. Para confirmar ou recusar, use a aba Novo pedido.</p>
        )}
        {usesDay(filter) && (
          <p className="muted small">
            {filter === "todos" ? "Pedidos abertos" : filter === "fechados" ? "Pedidos pagos" : "Pedidos cancelados"}{" "}
            {isAdmin ? "no dia escolhido." : "hoje."}
          </p>
        )}
      </section>

      {!list && live.error ? (
        <p className="card empty">
          Não foi possível carregar os pedidos.{" "}
          <button type="button" className="btn btn--small" onClick={() => void live.refresh()}>
            Tentar de novo
          </button>
        </p>
      ) : !list ? (
        <div className="card skeleton skeleton--list" />
      ) : list.length === 0 ? (
        <p className="card empty">{q || type ? "Nenhum pedido com esses filtros." : emptyText(filter)}</p>
      ) : (
        <section className="card list-card">
          <ul className="finance-list track-list">
            {list.map((o) => {
              const n = o.tableId ? numberOf.get(o.tableId) : undefined;
              const p = itemProgress(o);
              return (
                <li key={o.id}>
                  <button type="button" className="track-row" onClick={() => setOpenId(o.id)} aria-label={`Abrir pedido #${o.id}`}>
                    <span className={`code code--${o.type}`}>{orderCode(o, n)}</span>
                    <span className="finance-row__main">
                      <strong>{orderTitle(o, n)}</strong>
                      <small className="muted">
                        #{o.id} · {time.format(new Date(o.createdAt))}
                        {o.status !== "fechado" && o.status !== "cancelado" && ` · há ${since(o.createdAt, now)}`}
                        {o.createdByName ? ` · ${o.createdByName}` : o.source === "cliente" ? (o.type === "mesa" ? " · pelo QR" : " · pelo site") : ""}
                      </small>
                      {p && <small>{p}</small>}
                    </span>
                    <span className="finance-row__value">
                      <span className={`chip chip--${orderStatusTone(o)}`}>
                        {orderStatusLabel(o)}
                      </span>
                      <strong>{money(o.totals.totalCents)}</strong>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {openId !== null && (
        <OrderDetailModal
          orderId={openId}
          tableNumber={(() => {
            const o = [...(live.data?.active ?? []), ...(live.data?.ofDay ?? [])].find((x) => x.id === openId);
            return o?.tableId ? numberOf.get(o.tableId) : undefined;
          })()}
          onClose={() => setOpenId(null)}
          onChanged={async (message) => {
            setDone(message);
            await live.refresh();
          }}
        />
      )}
    </div>
  );
}

/** Em andamento e aguardando pagamento valem para qualquer dia; os demais filtros são de um dia. */
function usesDay(f: Filter) {
  return f === "fechados" || f === "cancelados" || f === "todos";
}

function emptyText(f: Filter) {
  switch (f) {
    case "ativos":
      return "Nenhum pedido em andamento agora.";
    case "confirmar":
      return "Nenhum pedido de cliente esperando confirmação.";
    case "cozinha":
      return "Nenhum pedido na cozinha agora.";
    case "aguardando":
      return "Nenhum pedido esperando pagamento.";
    case "prontos":
      return "Nenhum pedido pronto esperando entrega.";
    case "fechados":
      return "Nenhum pedido pago neste dia.";
    case "cancelados":
      return "Nenhum pedido cancelado neste dia.";
    default:
      return "Nenhum pedido neste dia.";
  }
}
