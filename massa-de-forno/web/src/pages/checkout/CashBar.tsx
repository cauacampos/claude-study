import { useState } from "react";
import { Lock, LockOpen } from "lucide-react";
import { api } from "../../api/client";
import type { CashSession } from "../../api/types";
import { money } from "../../lib/format";
import { Modal } from "../../components/Modal";
import { parseMoney } from "../pos/cart";

const time = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Situação do caixa: abrir (com o troco da gaveta) e fechar (contando o dinheiro). */
export function CashBar({ cash, onChanged }: { cash: CashSession | null; onChanged: () => void }) {
  const [opening, setOpening] = useState("");
  const [closing, setClosing] = useState(false);
  const [counted, setCounted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
    } finally {
      setBusy(false);
    }
  }

  if (!cash || cash.status !== "aberto") {
    const cents = parseMoney(opening);
    return (
      <section className="card cash-bar cash-bar--closed">
        <span className="thumb thumb--warn" aria-hidden>
          <Lock size={18} />
        </span>
        <div className="cash-bar__text">
          <strong>Caixa fechado</strong>
          <small className="muted">{result ?? "Para receber pagamentos, abra o caixa com o troco que está na gaveta."}</small>
        </div>
        <form
          className="cash-bar__form"
          onSubmit={(e) => {
            e.preventDefault();
            if (cents === null) return;
            void run(async () => {
              await api("/cash/open", { method: "POST", body: { openingCents: cents } });
              setOpening("");
              setResult(null);
              onChanged();
            });
          }}
        >
          <label className="field">
            <span className="sr-only">Troco inicial</span>
            <input
              inputMode="decimal"
              value={opening}
              onChange={(e) => setOpening(e.target.value)}
              placeholder="Troco inicial (R$)"
              aria-label="Troco inicial"
              aria-invalid={cents === null}
            />
          </label>
          <button className="btn btn--primary" disabled={busy || cents === null}>
            <LockOpen size={16} aria-hidden /> Abrir caixa
          </button>
        </form>
        {error && <p className="alert cash-bar__error" role="alert">{error}</p>}
      </section>
    );
  }

  const countedCents = parseMoney(counted);
  return (
    <section className="card cash-bar">
      <span className="thumb" aria-hidden>
        <LockOpen size={18} />
      </span>
      <div className="cash-bar__text">
        <strong>Caixa aberto às {time(cash.openedAt)}</strong>
        <small className="muted">
          Vendas {money(cash.totals.salesCents)} · dinheiro na gaveta {money(cash.totals.expectedCashCents)}
        </small>
      </div>
      <button type="button" className="btn" onClick={() => setClosing(true)}>
        <Lock size={16} aria-hidden /> Fechar caixa
      </button>

      {closing && (
        <Modal title="Fechar caixa" onClose={() => setClosing(false)}>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              if (countedCents === null || !counted.trim()) return;
              void run(async () => {
                const s = await api<CashSession>("/cash/close", { method: "POST", body: { countedCents } });
                const diff = s.totals.differenceCents ?? 0;
                setResult(
                  `Último caixa fechado: esperado ${money(s.totals.expectedCashCents)}, contado ${money(countedCents)}` +
                    (diff === 0 ? " — bateu certinho." : diff > 0 ? ` — sobrou ${money(diff)}.` : ` — faltou ${money(-diff)}.`),
                );
                setCounted("");
                setClosing(false);
                onChanged();
              });
            }}
          >
            <p className="muted small">
              Conte o dinheiro da gaveta. Deveria haver <strong>{money(cash.totals.expectedCashCents)}</strong> (troco inicial
              + vendas em dinheiro − sangrias).
            </p>
            <label className="field">
              <span>Dinheiro contado (R$)</span>
              <input
                inputMode="decimal"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
                placeholder="0,00"
                aria-invalid={countedCents === null}
              />
            </label>
            {error && <p className="alert" role="alert">{error}</p>}
            <div className="form__actions">
              <button type="button" className="btn" onClick={() => setClosing(false)}>
                Cancelar
              </button>
              <button className="btn btn--primary" disabled={busy || countedCents === null || !counted.trim()}>
                Fechar caixa
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
