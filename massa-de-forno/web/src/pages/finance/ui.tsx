import { useState, type ReactNode } from "react";
import { CheckCircle2 } from "lucide-react";
import { Modal } from "../../components/Modal";

/** Cartões de resumo no topo das abas. */
export function SummaryCards({ items }: { items: { label: string; value: string; hint?: string; tone?: "danger" | "warn" | "ok" }[] }) {
  return (
    <div className="finance-summary">
      {items.map((i) => (
        <div key={i.label} className={`card finance-summary__card ${i.tone ? `finance-summary__card--${i.tone}` : ""}`}>
          <span className="muted small">{i.label}</span>
          <strong>{i.value}</strong>
          {i.hint && <small className="muted">{i.hint}</small>}
        </div>
      ))}
    </div>
  );
}

export function Feedback({ done, error }: { done: string | null; error: string | null }) {
  return (
    <>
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
    </>
  );
}

/** Confirmação simples com o erro da API dentro da janela. */
export function ConfirmModal({
  title,
  children,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir");
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <div className="form">
        {children}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="button" className={`btn btn--primary ${danger ? "btn--danger" : ""}`} disabled={busy} onClick={() => void confirm()}>
          {busy ? "Aguarde…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/** Estado de envio de formulário: `submit(fn)` mostra o erro e libera o botão se falhar. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar");
      setBusy(false);
    }
  };
  return { busy, error, setError, submit };
}
