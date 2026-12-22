import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "../../api/client";
import type { PaymentMethod } from "../../api/types";
import { Modal } from "../../components/Modal";
import { usePolling } from "../../lib/usePolling";
import { Feedback, useSubmit } from "./ui";

const load = () => api<PaymentMethod[]>("/payment-methods", { query: { includeInactive: true } });

function settlementLabel(m: PaymentMethod) {
  if (m.settlementDays === null) return "data informada em cada pagamento";
  if (m.settlementDays === 0) return "cai na hora";
  return `cai em ${m.settlementDays} ${m.settlementDays === 1 ? "dia" : "dias"} (D+${m.settlementDays})`;
}

/** Formas de pagamento: taxa e prazo de cada uma. Dono e gerente editam. */
export function PaymentMethodsTab({ isAdmin }: { isAdmin: boolean }) {
  const { data, error, refresh } = usePolling(load, 120_000);
  const [done, setDone] = useState<string | null>(null);
  const [editing, setEditing] = useState<PaymentMethod | "nova" | null>(null);

  return (
    <>
      <Feedback done={done} error={error} />
      <div className="finance-filters">
        <p className="muted small finance-filters__text">
          A taxa é descontada do valor recebido (líquido) e o prazo diz quando a conta a receber vence. Mudanças valem para os próximos
          pagamentos.
        </p>
        {isAdmin && (
          <button type="button" className="btn btn--small" onClick={() => setEditing("nova")}>
            <Plus size={16} aria-hidden /> Nova forma
          </button>
        )}
      </div>
      <section className="card list-card">
        {!data ? (
          <div className="skeleton skeleton--list" />
        ) : (
          <ul className="finance-list">
            {data.map((m) => (
              <li key={m.code} className={`finance-row ${m.active ? "" : "finance-row--off"}`}>
                <div className="finance-row__main">
                  <strong>{m.name}</strong>
                  <small className="muted">
                    {settlementLabel(m)}
                    {m.isCash && " · entra na gaveta"}
                    {m.requiresCustomer && " · exige o nome do cliente"}
                  </small>
                </div>
                <div className="finance-row__value">
                  <strong>{m.feePercent > 0 ? `${String(m.feePercent).replace(".", ",")}%` : "sem taxa"}</strong>
                  {!m.active && <span className="chip">desativada</span>}
                </div>
                {isAdmin && (
                  <div className="finance-row__actions">
                    <button type="button" className="icon-btn icon-btn--ghost" aria-label={`Editar ${m.name}`} onClick={() => setEditing(m)}>
                      <Pencil size={16} />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {editing && (
        <MethodModal
          method={editing === "nova" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async (message) => {
            setEditing(null);
            setDone(message);
            await refresh();
          }}
        />
      )}
    </>
  );
}

function MethodModal({ method: m, onClose, onDone }: { method: PaymentMethod | null; onClose: () => void; onDone: (message: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState(m?.name ?? "");
  const [fee, setFee] = useState(m ? String(m.feePercent).replace(".", ",") : "0");
  const [informed, setInformed] = useState(m ? m.settlementDays === null : false);
  const [days, setDays] = useState(String(m?.settlementDays ?? 0));
  const [isCash, setIsCash] = useState(m?.isCash ?? false);
  const [requiresCustomer, setRequiresCustomer] = useState(m?.requiresCustomer ?? false);
  const [active, setActive] = useState(m?.active ?? true);
  const { busy, error, setError, submit } = useSubmit();

  return (
    <Modal title={m ? `Editar ${m.name}` : "Nova forma de pagamento"} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const feeN = Number(fee.replace(",", "."));
          const daysN = Number(days);
          if (!name.trim()) return setError("Informe o nome.");
          if (!m && !/^[a-z][a-z0-9_]{1,29}$/.test(code)) return setError("Código: letras minúsculas, números e _ (ex.: vale_refeicao).");
          if (!Number.isFinite(feeN) || feeN < 0 || feeN >= 100) return setError("Taxa entre 0 e 99,99%.");
          if (!informed && (!Number.isInteger(daysN) || daysN < 0)) return setError("Prazo em dias (0 = na hora).");
          const body = {
            name: name.trim(),
            feePercent: Math.round(feeN * 100) / 100,
            settlementDays: informed ? null : daysN,
            isCash,
            requiresCustomer,
          };
          void submit(async () => {
            if (m) await api(`/payment-methods/${m.code}`, { method: "PATCH", body: { ...body, active } });
            else await api("/payment-methods", { method: "POST", body: { ...body, code } });
            await onDone(m ? `"${name.trim()}" atualizada.` : `"${name.trim()}" cadastrada.`);
          });
        }}
      >
        <div className="field-row">
          <label className="field">
            <span>Nome</span>
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="ex.: Vale-refeição" />
          </label>
          {m ? (
            <label className="field">
              <span>Código</span>
              <input value={m.code} disabled />
            </label>
          ) : (
            <label className="field">
              <span>Código (não muda depois)</span>
              <input value={code} maxLength={30} onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))} placeholder="vale_refeicao" />
            </label>
          )}
        </div>
        <div className="field-row">
          <label className="field">
            <span>Taxa (%)</span>
            <input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
          </label>
          <label className="field">
            <span>Prazo (dias)</span>
            <input inputMode="numeric" value={informed ? "" : days} disabled={informed} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 3))} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={informed} onChange={(e) => setInformed(e.target.checked)} />
          <span>A data é informada em cada pagamento</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={isCash} onChange={(e) => setIsCash(e.target.checked)} />
          <span>É dinheiro em espécie (entra na gaveta do caixa)</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={requiresCustomer} onChange={(e) => setRequiresCustomer(e.target.checked)} />
          <span>Exige o nome do cliente (fiado)</span>
        </label>
        {m && (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>Ativa (aparece no caixa)</span>
          </label>
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Salvando…" : m ? "Salvar" : "Cadastrar"}
        </button>
      </form>
    </Modal>
  );
}
