import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarClock, CheckCircle2, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import type { Batch } from "../../api/types";
import { money } from "../../lib/format";
import { usePolling } from "../../lib/usePolling";
import { Modal } from "../../components/Modal";
import { brDate, expiryLabel, qty } from "./stock";

const WINDOWS = [3, 7, 15, 30];

/** Lotes vencidos e que vencem logo: para usar primeiro ou dar baixa. */
export function ExpiringTab({ switcher }: { switcher: ReactNode }) {
  const [days, setDays] = useState(7);
  // Janela da última busca que falhou: um erro antigo não vale para a janela nova.
  const [errorDays, setErrorDays] = useState<number | null>(null);
  const loader = useCallback(async () => {
    try {
      return { days, batches: await api<Batch[]>("/ingredients/batches/expiring", { query: { days: String(days) } }) };
    } catch (e) {
      setErrorDays(days);
      throw e;
    }
  }, [days]);
  const { data: result, error: lastError, refresh } = usePolling(loader, 60_000);
  const error = lastError && errorDays === days ? lastError : null;
  // Enquanto a janela nova não chega, não mostra a lista da antiga com o texto da nova.
  const data = result && result.days === days ? result.batches : null;
  const [discarding, setDiscarding] = useState<Batch | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Ao trocar a janela, busca de novo (o usePolling usa a função mais recente).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void refresh();
  }, [days, refresh]);
  // Tocar de novo na mesma janela tenta outra vez (ex.: depois de um erro de rede).
  const choose = (d: number) => (d === days ? void refresh() : setDays(d));

  const expired = (data ?? []).filter((b) => b.expired);
  const soon = (data ?? []).filter((b) => !b.expired);

  const row = (b: Batch) => (
    <li key={b.id} className="expiry-row">
      <span className="expiry-row__main">
        <strong>{b.ingredientName}</strong>
        <small className="muted">
          {b.code ? `Lote ${b.code}` : `Lote #${b.id}`} · {b.expiresAt ? brDate(b.expiresAt) : "sem validade"} · {qty(b.remaining, b.unit)} ·{" "}
          {money(Math.round(b.remaining * b.unitCostCents))}
        </small>
      </span>
      <span className={`chip ${b.expired ? "chip--danger" : (b.daysToExpire ?? 99) <= 2 ? "chip--warn" : ""}`}>{expiryLabel(b.daysToExpire)}</span>
      <button type="button" className="btn btn--small" onClick={() => setDiscarding(b)} aria-label={`Dar baixa: ${b.ingredientName}, ${b.code ? `lote ${b.code}` : `lote ${b.id}`}`}>
        <Trash2 size={14} aria-hidden /> Dar baixa
      </button>
    </li>
  );

  return (
    <div className="page stock-page">
      <header className="page__head">
        <h1>
          <CalendarClock size={24} aria-hidden /> Estoque
        </h1>
        <div className="tables-page__tools">{switcher}</div>
      </header>

      {done && (
        <p className="alert alert--ok alert--row" role="status">
          <CheckCircle2 size={18} aria-hidden />
          <span>{done}</span>
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <div className="chips-scroll" role="group" aria-label="Vencendo em até">
        {WINDOWS.map((d) => (
          <button key={d} type="button" className="cat-tab" aria-pressed={days === d} onClick={() => choose(d)}>
            Até {d} dias
          </button>
        ))}
      </div>

      <p className="muted small">
        Saídas e o consumo dos pedidos já tiram primeiro do lote que vence antes. Aqui ficam os lotes com saldo que estão vencidos ou
        vencem nos próximos {days} dias: use primeiro ou dê baixa no que estragou.
      </p>

      {!data && error ? (
        <p className="card empty">
          Não foi possível carregar os lotes.{" "}
          <button type="button" className="btn btn--small" onClick={() => void refresh()}>
            Tentar de novo
          </button>
        </p>
      ) : !data ? (
        <div className="card skeleton skeleton--list" />
      ) : data.length === 0 ? (
        <p className="card empty">Nenhum lote vencido ou vencendo nos próximos {days} dias.</p>
      ) : (
        <>
          {expired.length > 0 && (
            <section className="card list-card">
              <header className="list-card__head">
                <h2>Vencidos</h2>
                <span className="muted small">{expired.length}</span>
              </header>
              <ul className="expiry-list">{expired.map(row)}</ul>
            </section>
          )}
          {soon.length > 0 && (
            <section className="card list-card">
              <header className="list-card__head">
                <h2>Vencendo</h2>
                <span className="muted small">{soon.length}</span>
              </header>
              <ul className="expiry-list">{soon.map(row)}</ul>
            </section>
          )}
        </>
      )}

      {discarding && (
        <DiscardModal
          batch={discarding}
          onClose={() => setDiscarding(null)}
          onDone={async () => {
            setDone(`Baixa de ${qty(discarding.remaining, discarding.unit)} de ${discarding.ingredientName}.`);
            setDiscarding(null);
            await refresh();
          }}
        />
      )}
    </div>
  );
}

function DiscardModal({ batch, onClose, onDone }: { batch: Batch; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/ingredients/batches/${batch.id}/discard`, { method: "POST", body: { reason: reason.trim() || undefined } });
      await onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível dar baixa");
      setBusy(false);
    }
  };
  return (
    <Modal title={`Dar baixa em ${batch.ingredientName}?`} onClose={onClose}>
      <div className="form">
        <p>
          Sai do estoque tudo o que sobrou deste lote: <strong>{qty(batch.remaining, batch.unit)}</strong> (
          {money(Math.round(batch.remaining * batch.unitCostCents))} ao custo do lote).
        </p>
        <label className="field">
          <span>Motivo (opcional)</span>
          <input value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} placeholder={batch.expired ? "Vencido" : "ex.: estragou"} />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submit()}>
          {busy ? "Aguarde…" : "Dar baixa"}
        </button>
      </div>
    </Modal>
  );
}
