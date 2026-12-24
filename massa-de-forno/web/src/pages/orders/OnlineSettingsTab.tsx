import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Pencil, Plus, Ticket } from "lucide-react";
import { api } from "../../api/client";
import type { Coupon, OnlineSettings } from "../../api/types";
import { Modal } from "../../components/Modal";
import { brDate, centsInput, money, parseCents } from "../../lib/format";
import { Feedback, useSubmit } from "../finance/ui";

/** Texto curto do que o cupom dá. */
function couponLabel(c: Pick<Coupon, "kind" | "value">) {
  return c.kind === "percent" ? `${c.value}% de desconto` : `${money(c.value)} de desconto`;
}

/**
 * Pedido online pelo cardápio (dono e gerente): abrir/pausar, delivery e retirada, taxa de
 * entrega fixa, pedido mínimo e os cupons de desconto.
 */
export function OnlineSettingsTab() {
  const [settings, setSettings] = useState<OnlineSettings | null>(null);
  const [coupons, setCoupons] = useState<Coupon[] | null>(null);
  const [fee, setFee] = useState("");
  const [min, setMin] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Coupon | "novo" | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([api<OnlineSettings>("/online/settings"), api<Coupon[]>("/online/coupons")]);
      setSettings(s);
      setCoupons(c);
      setFee(centsInput(s.deliveryFeeCents));
      setMin(centsInput(s.minOrderCents));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível carregar");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(patch: Partial<OnlineSettings>, message: string) {
    setError(null);
    try {
      const s = await api<OnlineSettings>("/online/settings", { method: "PUT", body: patch });
      setSettings(s);
      setFee(centsInput(s.deliveryFeeCents));
      setMin(centsInput(s.minOrderCents));
      setDone(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar");
    }
  }

  if (!settings || !coupons) return error ? <Feedback done={null} error={error} /> : <div className="skeleton skeleton--list" />;

  return (
    <div className="online-settings">
      <Feedback done={done} error={error} />
      <section className="card online-settings__card">
        <header className="online-settings__head">
          <div>
            <h2>Pedido pelo site</h2>
            <p className="muted small">
              O cardápio da página inicial vira pedido de delivery ou retirada, sem conta. Cada pedido espera alguém aceitar em
              Novo pedido (como os do QR da mesa). Pedido que ninguém aceitar em 2 horas é recusado sozinho.
            </p>
          </div>
          <a className="btn btn--small btn--ghost" href="/" target="_blank" rel="noopener">
            <ExternalLink size={16} aria-hidden /> Ver o cardápio
          </a>
        </header>
        <div className="online-settings__toggles">
          <label className="check">
            <input type="checkbox" checked={settings.active} onChange={(e) => void save({ active: e.target.checked }, e.target.checked ? "Pedidos pelo site abertos." : "Pedidos pelo site pausados.")} />
            <span>
              <strong>Receber pedidos pelo site</strong> {settings.active ? "(aberto)" : "(pausado)"}
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.deliveryEnabled} onChange={(e) => void save({ deliveryEnabled: e.target.checked }, "Delivery atualizado.")} />
            <span>Delivery</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.pickupEnabled} onChange={(e) => void save({ pickupEnabled: e.target.checked }, "Retirada atualizada.")} />
            <span>Retirada no balcão</span>
          </label>
        </div>
        <form
          className="field-row online-settings__values"
          onSubmit={(e) => {
            e.preventDefault();
            const f = parseCents(fee || "0");
            const m = parseCents(min || "0");
            if (f === null || m === null) return setError("Valores inválidos.");
            void save({ deliveryFeeCents: f, minOrderCents: m }, "Taxa e pedido mínimo salvos.");
          }}
        >
          <label className="field">
            <span>Taxa de entrega (R$)</span>
            <input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
          </label>
          <label className="field">
            <span>Pedido mínimo (R$, sem a taxa)</span>
            <input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          </label>
          <button type="submit" className="btn btn--primary">
            Salvar valores
          </button>
        </form>
      </section>

      <section className="card online-settings__card">
        <header className="online-settings__head">
          <div>
            <h2>Cupons de desconto</h2>
            <p className="muted small">O cliente digita o código ao finalizar. O desconto vale sobre os itens (sem a taxa de entrega).</p>
          </div>
          <button type="button" className="btn btn--small btn--primary" onClick={() => setEditing("novo")}>
            <Plus size={16} aria-hidden /> Novo cupom
          </button>
        </header>
        {coupons.length === 0 ? (
          <p className="empty">Nenhum cupom ainda.</p>
        ) : (
          <ul className="finance-list">
            {coupons.map((c) => (
              <li key={c.id} className={`finance-row ${c.active ? "" : "finance-row--off"}`}>
                <div className="finance-row__main">
                  <strong className="online-settings__code">
                    <Ticket size={16} aria-hidden /> {c.code}
                  </strong>
                  <small className="muted">
                    {couponLabel(c)}
                    {c.minOrderCents > 0 && ` · a partir de ${money(c.minOrderCents)}`}
                    {c.validUntil && ` · até ${brDate(c.validUntil)}`}
                    {` · usado ${c.uses}${c.maxUses ? ` de ${c.maxUses}` : ""} ${c.uses === 1 ? "vez" : "vezes"}`}
                    {!c.active && " · desativado"}
                  </small>
                </div>
                <div className="finance-row__actions">
                  <button type="button" className="icon-btn icon-btn--ghost" aria-label={`Editar ${c.code}`} onClick={() => setEditing(c)}>
                    <Pencil size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing && (
        <CouponModal
          coupon={editing === "novo" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async (code) => {
            setEditing(null);
            setDone(`Cupom ${code} salvo.`);
            await load();
          }}
        />
      )}
    </div>
  );
}

function CouponModal({ coupon, onClose, onDone }: { coupon: Coupon | null; onClose: () => void; onDone: (code: string) => Promise<void> }) {
  const [code, setCode] = useState(coupon?.code ?? "");
  const [kind, setKind] = useState<Coupon["kind"]>(coupon?.kind ?? "percent");
  const [value, setValue] = useState(coupon ? (coupon.kind === "percent" ? String(coupon.value) : centsInput(coupon.value)) : "");
  const [min, setMin] = useState(coupon?.minOrderCents ? centsInput(coupon.minOrderCents) : "");
  const [until, setUntil] = useState(coupon?.validUntil ?? "");
  const [maxUses, setMaxUses] = useState(coupon?.maxUses ? String(coupon.maxUses) : "");
  const [active, setActive] = useState(coupon?.active ?? true);
  const { busy, error, setError, submit } = useSubmit();
  return (
    <Modal title={coupon ? `Editar cupom ${coupon.code}` : "Novo cupom"} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const v = kind === "percent" ? Number(value.replace(",", ".")) : parseCents(value);
          if (!v || (kind === "percent" && (!Number.isInteger(v) || v < 1 || v > 100))) {
            return setError(kind === "percent" ? "Informe a porcentagem (1 a 100)." : "Informe o valor do desconto.");
          }
          const m = min.trim() ? parseCents(min) : 0;
          if (m === null) return setError("Pedido mínimo inválido.");
          const uses = maxUses.trim() ? Number(maxUses) : null;
          if (uses !== null && (!Number.isInteger(uses) || uses < 1)) return setError("Limite de usos inválido.");
          void submit(async () => {
            const saved = await api<Coupon>(coupon ? `/online/coupons/${coupon.id}` : "/online/coupons", {
              method: coupon ? "PUT" : "POST",
              body: { code: code.trim(), kind, value: v, minOrderCents: m, validUntil: until || null, maxUses: uses, active },
            });
            await onDone(saved.code);
          });
        }}
      >
        <label className="field">
          <span>Código</span>
          <input value={code} maxLength={30} autoCapitalize="characters" placeholder="ex.: BEMVINDO" onChange={(e) => setCode(e.target.value)} />
          <small className="muted">3 a 30 letras, números, - ou _ (maiúsculas e minúsculas valem igual).</small>
        </label>
        <div className="segmented segmented--2" role="group" aria-label="Tipo de desconto">
          <button type="button" className="segmented__btn" aria-pressed={kind === "percent"} onClick={() => setKind("percent")}>
            Porcentagem (%)
          </button>
          <button type="button" className="segmented__btn" aria-pressed={kind === "fixed"} onClick={() => setKind("fixed")}>
            Valor (R$)
          </button>
        </div>
        <div className="field-row">
          <label className="field">
            <span>{kind === "percent" ? "Desconto (%)" : "Desconto (R$)"}</span>
            <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === "percent" ? "10" : "5,00"} />
          </label>
          <label className="field">
            <span>Pedido mínimo (R$, opcional)</span>
            <input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span>Vale até (opcional)</span>
            <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
          <label className="field">
            <span>Limite de usos (opcional)</span>
            <input inputMode="numeric" value={maxUses} onChange={(e) => setMaxUses(e.target.value)} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span>Cupom ativo</span>
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Salvando…" : "Salvar cupom"}
        </button>
      </form>
    </Modal>
  );
}
