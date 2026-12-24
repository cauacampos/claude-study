import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Bike,
  CalendarDays,
  ChefHat,
  CircleDollarSign,
  Clock,
  Flame,
  PackageX,
  RefreshCw,
  Search,
  ShoppingBag,
  TrendingDown,
  TrendingUp,
  UtensilsCrossed,
  type LucideIcon,
} from "lucide-react";
import type { Summary } from "../api/types";
import { ADMIN, can, useAuth } from "../auth/AuthContext";
import { firstName, greeting, money, since } from "../lib/format";
import { isWaitingCustomerOrder } from "../lib/orders";
import { useNow, usePolling } from "../lib/usePolling";
import {
  awaitingEntries,
  awaitingPayment,
  inProgress,
  inProgressEntries,
  loadDashboard,
  type DashboardData,
  type QueueEntry,
} from "./dashboard-data";

const REFRESH_MS = 15_000;

export function DashboardPage() {
  const { user } = useAuth();
  const now = useNow(1000);
  const { data, error, updatedAt, refresh } = usePolling(() => loadDashboard(user!), REFRESH_MS);

  return (
    <div className="dash">
      <div className="dash__main">
        <header className="hello">
          <div>
            <h1>
              {greeting(now)}, {firstName(user!.name)}
            </h1>
            <p className="muted">Acompanhe o movimento do restaurante e dê o seu melhor hoje.</p>
          </div>
          <div className="clock" aria-label="Data e hora">
            <span className="clock__time">
              <Clock size={18} aria-hidden />
              {now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
            </span>
            <span className="clock__date">
              <CalendarDays size={16} aria-hidden />
              {now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
            </span>
          </div>
        </header>

        {error && (
          <div className="alert alert--row" role="alert">
            <AlertTriangle size={18} aria-hidden />
            <span>{error}</span>
            <button className="btn btn--small" onClick={refresh}>
              Tentar de novo
            </button>
          </div>
        )}

        {!data ? (
          <DashboardSkeleton />
        ) : (
          <>
            <Kpis data={data} />
            <div className="dash__lists">
              {can(user, ADMIN) ? <PopularDishes data={data} /> : <TablesCard data={data} />}
              <LowStock data={data} />
            </div>
          </>
        )}
        {updatedAt && (
          <p className="updated muted">
            <RefreshCw size={12} aria-hidden /> Atualizado às{" "}
            {updatedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} · atualiza
            sozinho a cada {REFRESH_MS / 1000}s
          </p>
        )}
      </div>

      <Queue data={data} now={now} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Indicadores
// ---------------------------------------------------------------------------
function Kpis({ data }: { data: DashboardData }) {
  const active = inProgress(data);
  const ready = active.filter((o) => o.status === "pronto").length;
  const toConfirm = active.filter(isWaitingCustomerOrder).length;
  const waiting = awaitingPayment(data);
  const waitingCents =
    waiting.bills.reduce((s, b) => s + b.totals.remainingCents, 0) +
    waiting.orders.reduce((s, o) => s + o.totals.totalCents, 0);

  return (
    <div className="kpis">
      {data.today ? (
        <Revenue today={data.today.sales} yesterday={data.yesterday?.sales.revenueCents ?? 0} />
      ) : (
        <Kpi
          icon={UtensilsCrossed}
          tone="blue"
          label="Mesas ocupadas"
          value={`${data.tables.filter((t) => t.status === "ocupada").length}`}
          note={`de ${data.tables.filter((t) => t.status !== "inativa").length} mesas`}
        />
      )}
      <Kpi
        icon={ChefHat}
        tone="orange"
        label="Em andamento"
        value={String(active.length)}
        note={
          [toConfirm && `${toConfirm} a confirmar`, ready && `${ready} pronto${ready > 1 ? "s" : ""} para entregar`].filter(Boolean).join(" · ") ||
          "pedidos na cozinha ou no salão"
        }
      />
      {data.bills ? (
        <Kpi
          icon={CircleDollarSign}
          tone="green"
          label="Aguardando pagamento"
          value={String(waiting.bills.length + waiting.orders.length)}
          note={waitingCents ? `${money(waitingCents)} a receber` : "nada pendente"}
        />
      ) : (
        <Kpi
          icon={PackageX}
          tone="red"
          label="Insumos em falta"
          value={String(data.lowStock.length)}
          note="abaixo do estoque mínimo"
        />
      )}
    </div>
  );
}

function Revenue({ today, yesterday }: { today: Summary["sales"]; yesterday: number }) {
  const diff = yesterday > 0 ? ((today.revenueCents - yesterday) / yesterday) * 100 : null;
  const up = diff !== null && diff >= 0;
  return (
    <Kpi
      icon={CircleDollarSign}
      tone="blue"
      label="Faturamento hoje"
      value={money(today.revenueCents)}
      note={
        diff === null ? (
          `${today.closedSales} venda${today.closedSales === 1 ? "" : "s"} · ontem sem vendas`
        ) : (
          <>
            <span className={`trend ${up ? "trend--up" : "trend--down"}`}>
              {up ? <TrendingUp size={14} aria-hidden /> : <TrendingDown size={14} aria-hidden />}
              {up ? "+" : ""}
              {diff.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%
            </span>{" "}
            que ontem
          </>
        )
      }
    />
  );
}

function Kpi(props: {
  icon: LucideIcon;
  tone: "blue" | "orange" | "green" | "red";
  label: string;
  value: string;
  note: React.ReactNode;
}) {
  const Icon = props.icon;
  return (
    <section className="card kpi">
      <span className={`kpi__icon tone-${props.tone}`} aria-hidden>
        <Icon size={20} />
      </span>
      <div className="kpi__body">
        <h2 className="kpi__label">{props.label}</h2>
        <p className="kpi__value">{props.value}</p>
        <p className="kpi__note">{props.note}</p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Listas do meio
// ---------------------------------------------------------------------------
function PopularDishes({ data }: { data: DashboardData }) {
  const items = data.topProducts ?? [];
  return (
    <section className="card list-card">
      <header className="list-card__head">
        <h2>
          <Flame size={18} aria-hidden /> Pratos mais pedidos
        </h2>
        <span className="muted small">últimos 7 dias</span>
      </header>
      {items.length === 0 ? (
        <p className="empty">Nenhuma venda nos últimos 7 dias.</p>
      ) : (
        <ol className="rows">
          {items.map((p, i) => (
            <li key={p.productId} className="row">
              <span className="row__rank">{String(i + 1).padStart(2, "0")}</span>
              <span className="thumb" aria-hidden>
                {p.productName[0]}
              </span>
              <span className="row__main">
                <strong>{p.productName}</strong>
                <small>
                  {p.quantity} pedido{p.quantity === 1 ? "" : "s"} · {money(p.revenueCents)}
                </small>
              </span>
              <span className={`chip chip--abc-${p.abcClass}`} title="Curva ABC">
                {p.abcClass}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function TablesCard({ data }: { data: DashboardData }) {
  const tables = data.tables.filter((t) => t.status !== "inativa").sort((a, b) => a.number - b.number);
  return (
    <section className="card list-card">
      <header className="list-card__head">
        <h2>
          <UtensilsCrossed size={18} aria-hidden /> Mesas
        </h2>
      </header>
      <ul className="tables-grid">
        {tables.map((t) => (
          <li key={t.id} className={`table-tile table-tile--${t.status}`}>
            <strong>{t.number}</strong>
            <small>{t.status}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LowStock({ data }: { data: DashboardData }) {
  return (
    <section className="card list-card">
      <header className="list-card__head">
        <h2>
          <PackageX size={18} aria-hidden /> Estoque baixo
        </h2>
        <span className="muted small">{data.lowStock.length} insumo(s)</span>
      </header>
      {data.lowStock.length === 0 ? (
        <p className="empty">Todos os insumos acima do mínimo.</p>
      ) : (
        <ul className="rows">
          {data.lowStock.map((i) => (
            <li key={i.id} className="row">
              <span className="thumb thumb--warn" aria-hidden>
                {i.name[0]}
              </span>
              <span className="row__main">
                <strong>{i.name}</strong>
                <small>
                  Estoque: {fmtQty(i.stockQuantity)} {i.unit} · mínimo {fmtQty(i.minStock)} {i.unit}
                </small>
              </span>
              <span className={`chip ${i.stockQuantity <= 0 ? "chip--danger" : "chip--warn"}`}>
                {i.stockQuantity <= 0 ? "Em falta" : "Repor"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function fmtQty(n: number) {
  return n.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
}

// ---------------------------------------------------------------------------
// Fila da direita
// ---------------------------------------------------------------------------
type Tab = "progress" | "payment";

function Queue({ data, now }: { data: DashboardData | null; now: Date }) {
  const canSeeBills = Boolean(data?.bills);
  const [tab, setTab] = useState<Tab>("progress");
  const [q, setQ] = useState("");

  const entries = useMemo(() => {
    if (!data) return [];
    const list =
      tab === "payment" && canSeeBills
        ? awaitingEntries(data, money)
        : inProgressEntries(data);
    const term = q.trim().toLowerCase();
    return term
      ? list.filter((e) => `${e.code} ${e.title} ${e.detail}`.toLowerCase().includes(term))
      : list;
  }, [data, tab, q, canSeeBills]);

  const counts = data
    ? {
        progress: inProgress(data).length,
        payment: canSeeBills ? awaitingEntries(data, money).length : 0,
      }
    : { progress: 0, payment: 0 };

  return (
    <aside className="card queue" aria-label="Pedidos">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "progress"} className="tab" onClick={() => setTab("progress")}>
          Em andamento <span className="tab__count">{counts.progress}</span>
        </button>
        {canSeeBills && (
          <button role="tab" aria-selected={tab === "payment"} className="tab" onClick={() => setTab("payment")}>
            Aguardando pagamento <span className="tab__count">{counts.payment}</span>
          </button>
        )}
      </div>
      <label className="search">
        <Search size={16} aria-hidden />
        <input
          type="search"
          placeholder="Buscar mesa, cliente ou nº do pedido"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Buscar"
        />
      </label>
      {!data ? (
        <ul className="queue__list">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="skeleton skeleton--row" />
          ))}
        </ul>
      ) : entries.length === 0 ? (
        <p className="empty">
          {q ? "Nada encontrado." : tab === "progress" ? "Nenhum pedido em andamento." : "Ninguém esperando para pagar."}
        </p>
      ) : (
        <ul className="queue__list">
          {entries.map((e) => (
            <QueueRow key={e.key} entry={e} now={now} />
          ))}
        </ul>
      )}
    </aside>
  );
}

const KIND_ICON: Record<QueueEntry["kind"], LucideIcon> = {
  mesa: UtensilsCrossed,
  balcao: ShoppingBag,
  delivery: Bike,
};

function QueueRow({ entry, now }: { entry: QueueEntry; now: Date }) {
  const Icon = KIND_ICON[entry.kind];
  return (
    <li className="queue-row">
      <span className={`code code--${entry.kind}`}>{entry.code}</span>
      <span className="row__main">
        <strong>{entry.title}</strong>
        <small>
          <Icon size={12} aria-hidden /> {entry.detail} · {since(entry.since, now)}
        </small>
      </span>
      <span className={`chip chip--${entry.badge.tone}`}>{entry.badge.label}</span>
    </li>
  );
}

function DashboardSkeleton() {
  return (
    <>
      <div className="kpis">
        {[0, 1, 2].map((i) => (
          <div key={i} className="card skeleton skeleton--kpi" />
        ))}
      </div>
      <div className="dash__lists">
        <div className="card skeleton skeleton--list" />
        <div className="card skeleton skeleton--list" />
      </div>
    </>
  );
}
