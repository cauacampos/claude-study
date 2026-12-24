import { CUSTOMER_NOTES_HINT } from "../../lib/validation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileClock,
  History,
  Megaphone,
  Pencil,
  Search,
  ShieldCheck,
  UserX,
  Users,
} from "lucide-react";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import {
  ANONYMIZE_REASONS,
  AUDIT_ACTIONS,
  type AnonymizeReason,
  type AuditAction,
  type AuditPage,
  type CustomerDetail,
  type FullCustomer,
  type PublicPrivacyInfo,
  type RetentionResult,
  type StaffUser,
} from "../../api/types";
import { Modal } from "../../components/Modal";
import { brDateTime, money } from "../../lib/format";
import { Feedback } from "../finance/ui";

type Tab = "aviso" | "clientes" | "retencao" | "auditoria";

const TABS: { value: Tab; label: string; icon: typeof Users }[] = [
  { value: "aviso", label: "Aviso", icon: Megaphone },
  { value: "clientes", label: "Clientes", icon: Users },
  { value: "retencao", label: "Retenção", icon: FileClock },
  { value: "auditoria", label: "Auditoria", icon: History },
];

/** Mesmos limites da API (PRIVACY_CONTACT_MAX e CUSTOMER_LIMITS). */
const CONTACT_MAX = 120;
const LIMITS = { name: 80, phone: 20, email: 120, address: 200, addressNotes: 100, notes: 300 };
/** Prazo da trilha de auditoria (AUDIT_RETENTION_DAYS na API: 5 anos). */
const AUDIT_RETENTION_YEARS = 5;
/** Mesmo limite da API (ANONYMIZE_NOTE_MAX). */
const ANONYMIZE_NOTE_MAX = 100;

/** Mesma regra da API (isValidPrivacyContact): e-mail, ou telefone com 10 a 13 dígitos. */
function isValidContact(v: string) {
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true;
  if (!/^[+\d\s().-]+$/.test(v)) return false;
  const digits = v.replace(/\D/g, "").length;
  return digits >= 10 && digits <= 13;
}

/** Mesma regra da API: o texto do motivo não leva e-mail nem número com 8+ dígitos. */
function looksPersonal(v: string) {
  return /\S+@\S+/.test(v) || /(\d[\s.()\/-]*){8,}/.test(v);
}

/** Privacidade (LGPD), só dono/gerente: aviso, direitos dos clientes, retenção e trilha de auditoria. */
export function PrivacyPage() {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = sessionStorage.getItem("mdf.privacidade.aba") as Tab | null;
    return saved && TABS.some((t) => t.value === saved) ? saved : "aviso";
  });
  const choose = (t: Tab) => {
    setTab(t);
    sessionStorage.setItem("mdf.privacidade.aba", t);
  };
  return (
    <div className="page privacy-page">
      <header className="page__head">
        <div>
          <h1>
            <ShieldCheck size={24} aria-hidden /> Privacidade
          </h1>
          <p className="muted">Aviso aos clientes, pedidos de acesso e exclusão, retenção e quem fez o quê.</p>
        </div>
      </header>
      <div className="chips-scroll finance-tabs" role="group" aria-label="Parte da privacidade">
        {TABS.map(({ value, label, icon: Icon }) => (
          <button key={value} type="button" className="cat-tab" aria-pressed={tab === value} onClick={() => choose(value)}>
            <Icon size={16} aria-hidden /> {label}
          </button>
        ))}
      </div>
      {tab === "aviso" && <NoticeTab />}
      {tab === "clientes" && <CustomersTab />}
      {tab === "retencao" && <RetentionTab />}
      {tab === "auditoria" && <AuditTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Aviso
// ---------------------------------------------------------------------------

function NoticeTab() {
  const [contact, setContact] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<PublicPrivacyInfo>("/public/privacy")
      .then((i) => setContact(i.contact ?? ""))
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar"));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    const value = contact?.trim() ?? "";
    if (value && !isValidContact(value)) {
      setDone(null);
      setError("Informe um e-mail (ex.: privacidade@restaurante.com.br) ou um telefone/WhatsApp com DDD (ex.: (11) 99999-0000).");
      return;
    }
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await api<PublicPrivacyInfo>("/settings/privacy-contact", { method: "PUT", body: { contact: contact?.trim() || null } });
      setContact(r.contact ?? "");
      setDone(r.contact ? "Contato salvo. Ele já aparece no aviso de privacidade." : "Contato removido: o aviso pede para falar com a gerência.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card privacy-card">
      <h2>Contato para pedidos sobre dados</h2>
      <p className="muted small">
        Aparece no aviso de privacidade (link no rodapé do cardápio, da mesa e do login). Use um e-mail ou telefone/WhatsApp do
        restaurante, não um pessoal (a trilha guarda o valor anterior e o novo). Sem contato, o aviso diz para falar com a gerência no
        restaurante.
      </p>
      <form className="form privacy-contact" onSubmit={save}>
        <label className="field">
          <span>E-mail ou WhatsApp</span>
          <input
            value={contact ?? ""}
            maxLength={CONTACT_MAX}
            disabled={contact === null}
            onChange={(e) => setContact(e.target.value)}
            placeholder="ex.: privacidade@restaurante.com.br"
          />
          <small className="muted">
            {(contact ?? "").length}/{CONTACT_MAX}
          </small>
        </label>
        <Feedback done={done} error={error} />
        <div className="form__actions">
          <Link to="/privacidade" target="_blank" rel="noopener noreferrer" className="btn btn--ghost">
            <ExternalLink size={16} aria-hidden /> Ver o aviso
          </Link>
          <button className="btn btn--primary" disabled={busy || contact === null}>
            {busy ? "Salvando…" : "Salvar"}
          </button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Clientes: acesso, correção, consentimentos e anonimização
// ---------------------------------------------------------------------------

function CustomersTab() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<FullCustomer[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function search(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    try {
      setResults(await api<FullCustomer[]>("/customers", { query: { q: q.trim(), includeInactive: true } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível buscar");
    }
  }

  return (
    <div className="privacy-customers">
      <section className="card privacy-card">
        <form className="privacy-search" onSubmit={search}>
          <label className="search">
            <Search size={16} aria-hidden />
            <input type="search" value={q} maxLength={80} onChange={(e) => setQ(e.target.value)} placeholder="Nome ou telefone com DDD" aria-label="Buscar cliente" />
          </label>
          <button className="btn btn--primary">Buscar</button>
        </form>
        <p className="muted small">Clientes anonimizados não aparecem na busca.</p>
        <Feedback done={null} error={error} />
        {results &&
          (results.length === 0 ? (
            <p className="empty empty--small">Nenhum cliente encontrado.</p>
          ) : (
            <ul className="privacy-results">
              {results.map((c) => (
                <li key={c.id}>
                  <button type="button" className={`privacy-result ${selected === c.id ? "privacy-result--on" : ""}`} onClick={() => setSelected(c.id)}>
                    <span className="row__main">
                      <strong>{c.name}</strong>
                      <small className="muted">{c.phone ?? "sem telefone"}</small>
                    </span>
                    {!c.active && <span className="chip chip--danger">inativo</span>}
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </section>
      {selected !== null && <CustomerCard key={selected} id={selected} onChanged={() => void search()} />}
    </div>
  );
}

function CustomerCard({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { user } = useAuth();
  // Mesma regra da API: exportar e corrigir, dono/gerente; anonimizar, só o dono.
  const isOwner = user?.role === "dono";
  const [c, setC] = useState<CustomerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const [revoke, setRevoke] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<CustomerDetail>(`/customers/${id}`)
      .then((d) => {
        setC(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar"));
  }, [id]);
  useEffect(load, [load]);

  async function exportData() {
    setError(null);
    try {
      const data = await api<unknown>(`/customers/${id}/export`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `cliente-${id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setDone("Arquivo baixado. Entregue ao cliente por um canal seguro e apague a cópia depois.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível exportar");
    }
  }

  async function toggle(kind: "loyalty" | "marketing", value: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/customers/${id}/consents`, { method: "PUT", body: { [kind]: value } });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar");
    } finally {
      setBusy(false);
    }
  }

  if (!c) {
    return error ? <Feedback done={null} error={error} /> : <div className="card skeleton skeleton--list" />;
  }
  const anonymized = !!c.anonymizedAt;
  const rows: [string, string | null][] = [
    ["Telefone", c.phone],
    ["E-mail", c.email],
    ["Endereço", [c.address, c.addressNotes].filter(Boolean).join(" - ") || null],
    ["Aniversário", c.birthDate ? c.birthDate.split("-").reverse().join("/") : null],
    ["Observações", c.notes],
    ["Cadastrado em", brDateTime(c.createdAt)],
  ];

  return (
    <section className="card privacy-card privacy-customer">
      <header className="privacy-customer__head">
        <div>
          <h2>{c.name}</h2>
          <p className="muted small">
            {anonymized
              ? `Anonimizado em ${brDateTime(c.anonymizedAt!)}`
              : `${c.history.purchases} compra(s) · ${money(c.history.totalSpentCents)}${
                  c.history.lastPurchaseAt ? ` · última em ${brDateTime(c.history.lastPurchaseAt)}` : ""
                }`}
          </p>
        </div>
        {c.history.openTabCents > 0 && <span className="chip chip--warn">fiado {money(c.history.openTabCents)}</span>}
      </header>

      <dl className="privacy-data">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={v ? "" : "muted"}>{v ?? "—"}</dd>
          </div>
        ))}
      </dl>

      {!anonymized && (
        <fieldset className="privacy-consents" disabled={busy}>
          <legend>Consentimentos</legend>
          <ConsentSwitch
            label="Participa da fidelidade"
            at={c.loyaltyConsentAt}
            onChange={(v) => (v ? void toggle("loyalty", true) : setRevoke(true))}
          />
          <ConsentSwitch label="Aceita contato de marketing" at={c.marketingConsentAt} onChange={(v) => void toggle("marketing", v)} />
        </fieldset>
      )}

      <Feedback done={done} error={error} />
      <div className="privacy-actions">
        <button type="button" className="btn" onClick={() => void exportData()}>
          <Download size={16} aria-hidden /> Exportar dados
        </button>
        {!anonymized && (
          <>
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              <Pencil size={16} aria-hidden /> Corrigir
            </button>
            {isOwner && (
              <button type="button" className="btn btn--danger" onClick={() => setConfirm(true)}>
                <UserX size={16} aria-hidden /> Anonimizar
              </button>
            )}
          </>
        )}
      </div>
      {!anonymized && !isOwner && <p className="muted small">Só o dono anonimiza um cliente. Peça a ele se o cliente pediu a exclusão.</p>}

      {confirm && isOwner && (
        <AnonymizeModal
          customer={c}
          onClose={() => setConfirm(false)}
          onDone={() => {
            setConfirm(false);
            setDone("Cliente anonimizado. As vendas continuam nos relatórios, sem identificar a pessoa.");
            load();
            onChanged();
          }}
        />
      )}
      {revoke && (
        <RevokeLoyaltyModal
          customer={c}
          onClose={() => setRevoke(false)}
          onDone={() => {
            setRevoke(false);
            setDone("Fidelidade desligada. Os carimbos e prêmios não usados foram apagados.");
            load();
          }}
        />
      )}
      {editing && (
        <CustomerEdit
          customer={c}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setDone("Cadastro corrigido.");
            load();
            onChanged();
          }}
        />
      )}
    </section>
  );
}

/**
 * Desligar a fidelidade: mostra antes quantos carimbos e prêmios não usados serão apagados
 * (GET /loyalty/customers/:id, `revokeWouldRemove`). A API recusa (409) se houver prêmio num
 * pedido em andamento; a mensagem aparece aqui.
 */
function RevokeLoyaltyModal({ customer, onClose, onDone }: { customer: FullCustomer; onClose: () => void; onDone: () => void }) {
  const [preview, setPreview] = useState<{ stamps: number; rewards: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ revokeWouldRemove: { stamps: number; rewards: number } }>(`/loyalty/customers/${customer.id}`)
      .then((card) => setPreview(card.revokeWouldRemove))
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar a fidelidade"));
  }, [customer.id]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await api(`/customers/${customer.id}/consents`, { method: "PUT", body: { loyalty: false } });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível desligar a fidelidade");
      setBusy(false);
    }
  }

  return (
    <Modal title={`Desligar a fidelidade de ${customer.name}?`} onClose={onClose}>
      <div className="form">
        {preview ? (
          <p>
            Serão apagados <strong>{preview.stamps} carimbo(s)</strong> e <strong>{preview.rewards} prêmio(s) não usado(s)</strong>. Os
            prêmios já resgatados ficam (fazem parte das vendas). <strong>Não dá para desfazer</strong>: se o cliente aceitar de novo,
            o cartão começa do zero.
          </p>
        ) : (
          !error && <div className="skeleton skeleton--list" />
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn btn--primary btn--danger" disabled={busy || !preview} onClick={() => void confirm()}>
          {busy ? "Aguarde…" : "Desligar e apagar"}
        </button>
      </div>
    </Modal>
  );
}

/** Anonimizar (só o dono): motivo em categoria e um complemento curto opcional, sem dado pessoal. */
function AnonymizeModal({ customer, onClose, onDone }: { customer: FullCustomer; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<AnonymizeReason | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason) return setError("Escolha o motivo.");
    if (looksPersonal(note)) return setError("O complemento vai para a trilha: não escreva telefone, e-mail ou documento.");
    setBusy(true);
    setError(null);
    try {
      await api(`/customers/${customer.id}/anonymize`, { method: "POST", body: { reason, note: note.trim() || undefined } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível anonimizar");
      setBusy(false);
    }
  }

  return (
    <Modal title={`Anonimizar ${customer.name}?`} onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <p>
          Nome, telefone, e-mail, endereço, aniversário, observações e os pontos da fidelidade ainda não usados serão apagados,
          também nas cópias e observações dos pedidos e contas. As vendas, os valores e os prêmios já resgatados ficam.{" "}
          <strong>Não dá para desfazer.</strong> Backups antigos do banco ainda guardam os dados até serem descartados.
        </p>
        <label className="field">
          <span>Motivo</span>
          <select value={reason} onChange={(e) => setReason(e.target.value as AnonymizeReason | "")}>
            <option value="">Escolha…</option>
            {(Object.keys(ANONYMIZE_REASONS) as AnonymizeReason[]).map((r) => (
              <option key={r} value={r}>
                {ANONYMIZE_REASONS[r]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Complemento (opcional)</span>
          <input value={note} maxLength={ANONYMIZE_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="ex.: pedido por e-mail em 20/12" />
          <small className="muted">
            {note.length}/{ANONYMIZE_NOTE_MAX} · vai para a trilha: sem nome, telefone ou e-mail
          </small>
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary btn--danger" disabled={busy}>
          {busy ? "Aguarde…" : "Anonimizar"}
        </button>
      </form>
    </Modal>
  );
}

function ConsentSwitch({ label, at, onChange }: { label: string; at: string | null; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={at !== null} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch__track" aria-hidden />
      <span>
        <strong>{label}</strong>
        <small className="muted"> — {at ? `desde ${brDateTime(at)}` : "sem consentimento"}</small>
      </span>
    </label>
  );
}

/** Correção do cadastro (LGPD art. 18, III). */
function CustomerEdit({ customer, onClose, onSaved }: { customer: FullCustomer; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: customer.name,
    phone: customer.phone ?? "",
    email: customer.email ?? "",
    address: customer.address ?? "",
    addressNotes: customer.addressNotes ?? "",
    notes: customer.notes ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((old) => ({ ...old, ...p }));
  const orNull = (v: string) => v.trim() || null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!f.name.trim()) return setError("Informe o nome");
    setBusy(true);
    setError(null);
    try {
      await api(`/customers/${customer.id}`, {
        method: "PATCH",
        body: {
          name: f.name.trim(),
          phone: orNull(f.phone),
          email: orNull(f.email),
          address: orNull(f.address),
          addressNotes: orNull(f.addressNotes),
          notes: orNull(f.notes),
        },
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar");
      setBusy(false);
    }
  }

  const field = (key: keyof typeof f, label: string, max: number, extra: Record<string, string> = {}) => (
    <label className="field">
      <span>{label}</span>
      <input value={f[key]} maxLength={max} onChange={(e) => set({ [key]: e.target.value })} {...extra} />
    </label>
  );

  return (
    <Modal title={`Corrigir ${customer.name}`} onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        {field("name", "Nome", LIMITS.name)}
        {field("phone", "Telefone com DDD", LIMITS.phone, { inputMode: "tel" })}
        {field("email", "E-mail", LIMITS.email, { type: "email" })}
        {field("address", "Endereço de entrega", LIMITS.address)}
        {field("addressNotes", "Complemento", LIMITS.addressNotes)}
        <label className="field">
          <span>Observações (só a gestão vê)</span>
          <input value={f.notes} maxLength={LIMITS.notes} onChange={(e) => set({ notes: e.target.value })} aria-describedby="notes-hint" />
          <small id="notes-hint" className="muted">
            {CUSTOMER_NOTES_HINT}
          </small>
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn--primary" disabled={busy}>
            {busy ? "Salvando…" : "Salvar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Retenção
// ---------------------------------------------------------------------------

function RetentionTab() {
  const { user } = useAuth();
  // Mesma regra da API: rodar com a trava acionada (`force`), só o dono.
  const isOwner = user?.role === "dono";
  const [days, setDays] = useState<number | null>(null);
  const [result, setResult] = useState<RetentionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<PublicPrivacyInfo>("/public/privacy")
      .then((i) => setDays(i.customerRetentionDays))
      .catch(() => setDays(null));
  }, []);

  async function run(force = false) {
    setBusy(true);
    setError(null);
    try {
      setResult(await api<RetentionResult>("/privacy/retention/run", { method: "POST", body: force ? { force: true } : {} }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível rodar a retenção");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card privacy-card">
      <h2>Retenção dos dados</h2>
      <ul className="privacy-rules">
        <li>
          Cliente <strong>sem compra nem conta em mesa há {days ?? 365} dias</strong> (ou, se nunca comprou, cadastrado há mais tempo que isso) é
          anonimizado: o contato sai, as vendas ficam.
        </li>
        <li>Quem tem fiado (ou outra forma que exige cliente) em aberto, ou pedido ou conta de mesa em andamento, é pulado até acertar.</li>
        <li>
          Pedido do site (delivery ou retirada): nome, telefone, endereço e observações saem <strong>90 dias</strong> depois do
          fim do pedido, ou <strong>30 dias</strong> depois se ele foi cancelado antes de ir para a cozinha. Com fiado em aberto,
          ficam só nome e telefone até acertar. O pedido e os valores ficam.
        </li>
        <li>
          A trilha de auditoria guarda {AUDIT_RETENTION_YEARS} anos (prazo a confirmar com o contador); logins vencidos também são
          apagados.
        </li>
        <li>Roda sozinha ao ligar o sistema e uma vez por dia. Aqui dá para rodar agora.</li>
        <li>
          Trava: se o relógio do servidor estiver antes da última rodada, se passaram mais de 30 dias desde a última, se fosse
          anonimizar mais de 20% dos clientes ou apagar mais de 20% da trilha, ela não roda sozinha; aqui aparece o aviso e o dono
          decide.
        </li>
      </ul>
      <Feedback done={null} error={error} />
      <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void run()}>
        {busy ? "Rodando…" : "Rodar agora"}
      </button>
      {result?.blocked && (
        <div className="alert privacy-warning" role="alert">
          <p>
            <strong>A retenção não rodou.</strong> {result.blocked.message}
          </p>
          {isOwner ? (
            <>
              <p className="small">Se a data do servidor e o prazo estão certos, rode mesmo assim (fica registrado na trilha).</p>
              <button type="button" className="btn btn--danger btn--small" disabled={busy} onClick={() => void run(true)}>
                Rodar mesmo assim
              </button>
            </>
          ) : (
            <p className="small">Só o dono pode rodar com a trava acionada: peça ao dono para conferir a data do servidor e decidir.</p>
          )}
        </div>
      )}
      {result && !result.blocked && (
        <p className="alert alert--ok privacy-result-box" role="status">
          {result.anonymized === 0 ? "Nenhum cliente precisou ser anonimizado." : `${result.anonymized} cliente(s) anonimizado(s).`}
          {result.skipped > 0 && ` ${result.skipped} pulado(s) por fiado ou pedido em andamento.`}
          {result.failed > 0 && ` ${result.failed} com erro (tente de novo; se repetir, avise o suporte).`}
          {result.onlineOrdersCleared > 0 && ` ${result.onlineOrdersCleared} pedido(s) do site com dados pessoais apagados.`}
          {result.auditPurged > 0 && ` ${result.auditPurged} registro(s) antigos da trilha apagados.`}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Auditoria
// ---------------------------------------------------------------------------

const PAGE_SIZE = 30;

function AuditTab() {
  const [filters, setFilters] = useState({ from: "", to: "", action: "", userId: "" });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditPage | null>(null);
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<StaffUser[]>("/users")
      .then(setUsers)
      .catch(() => setUsers([]));
  }, []);

  useEffect(() => {
    let alive = true;
    api<AuditPage>("/audit", { query: { ...filters, page, pageSize: PAGE_SIZE } })
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Não foi possível carregar"));
    return () => {
      alive = false;
    };
  }, [filters, page]);

  const set = (p: Partial<typeof filters>) => {
    setFilters((f) => ({ ...f, ...p }));
    setPage(1);
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <section className="card privacy-card">
      <div className="audit-filters">
        <label className="field">
          <span>De</span>
          <input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </label>
        <label className="field">
          <span>Até</span>
          <input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </label>
        <label className="field">
          <span>Ação</span>
          <select value={filters.action} onChange={(e) => set({ action: e.target.value })}>
            <option value="">Todas</option>
            {(Object.keys(AUDIT_ACTIONS) as AuditAction[]).map((a) => (
              <option key={a} value={a}>
                {AUDIT_ACTIONS[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Quem</span>
          <select value={filters.userId} onChange={(e) => set({ userId: e.target.value })}>
            <option value="">Todos</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Feedback done={null} error={error} />
      {!data ? (
        <div className="skeleton skeleton--list" />
      ) : data.items.length === 0 ? (
        <p className="empty empty--small">Nada registrado com esses filtros.</p>
      ) : (
        <ul className="audit-list">
          {data.items.map((e) => (
            <li key={e.id} className="audit-row">
              <span className="audit-row__when muted small">{brDateTime(e.at)}</span>
              <span className="row__main">
                <strong>{AUDIT_ACTIONS[e.action] ?? e.action}</strong>
                <small className="muted">
                  {describeEntity(e.entity, e.entityId)}
                  {e.details && ` · ${describeDetails(e.details)}`}
                </small>
              </span>
              <span className="audit-row__who">
                {e.userName ? (
                  <>
                    {e.userName}
                    {e.username && <small className="muted"> ({e.username})</small>}
                  </>
                ) : (
                  <span className="muted">sistema</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > PAGE_SIZE && (
        <nav className="audit-pager" aria-label="Páginas da trilha">
          <button type="button" className="btn btn--small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft size={16} aria-hidden /> Anterior
          </button>
          <span className="muted small">
            Página {page} de {pages} · {data.total} registro(s)
          </span>
          <button type="button" className="btn btn--small" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Próxima <ChevronRight size={16} aria-hidden />
          </button>
        </nav>
      )}
    </section>
  );
}

const ENTITY_LABEL: Record<string, string> = {
  usuario: "Usuário",
  rede: "Rede",
  pedido: "Pedido",
  conta: "Conta",
  caixa: "Caixa",
  cliente: "Cliente",
  sistema: "Sistema",
  configuracao: "Configuração",
  recebivel: "Conta a receber",
  pagavel: "Conta a pagar",
  produto: "Produto",
  insumo: "Insumo",
  forma_pagamento: "Forma de pagamento",
  fidelidade: "Fidelidade",
  mesa: "Mesa",
};

function describeEntity(entity: string, id: number | null) {
  return `${ENTITY_LABEL[entity] ?? entity}${id !== null ? ` #${id}` : ""}`;
}

const DETAIL_LABEL: Record<string, string> = {
  requiresCustomer: "exige cliente",
  from: "de",
  to: "para",
  fromCents: "de",
  toCents: "para",
  openingCents: "troco",
  expectedCents: "esperado",
  countedCents: "contado",
  differenceCents: "diferença",
  granted: "aceitou",
  network: "rede",
  itemId: "item",
  previousStatus: "status antes",
  anonymized: "anonimizados",
  skipped: "pulados",
  auditPurged: "registros apagados",
  onlineOrdersCleared: "pedidos do site limpos",
  automatic: "automático",
  rejectedQr: "pedido do QR recusado",
  rejectedSite: "pedido do site recusado",
  set: "preenchido",
  role: "perfil",
  setup: "primeiro acesso",
  fields: "campos",
  reason: "motivo",
  note: "complemento",
  stampsRemoved: "carimbos apagados",
  rewardsRemoved: "prêmios apagados",
  rewardsKept: "prêmios resgatados mantidos",
  failed: "com erro",
  forced: "rodada forçada",
  candidates: "candidatos",
  activeCustomers: "clientes ativos",
  amountCents: "valor",
  paymentMethod: "forma",
  category: "categoria",
  supplierId: "fornecedor nº",
  costFromCents: "custo de",
  costToCents: "custo para",
  itemsFrom: "insumos antes",
  itemsTo: "insumos depois",
  code: "forma",
  feeFrom: "taxa de (%)",
  feeTo: "taxa para (%)",
  daysFrom: "prazo de (dias)",
  daysTo: "prazo para (dias)",
  number: "mesa nº",
  active: "ativa",
  stampsRequired: "carimbos por prêmio",
  minPurchaseCents: "compra mínima",
  rewardProductId: "produto-prêmio",
  rewardValidDays: "validade do prêmio (dias)",
};

/** Motivos e travas com nome legível (o resto aparece como veio). */
const VALUE_LABEL: Record<string, string> = {
  ...ANONYMIZE_REASONS,
  relogio: "relógio antes da última rodada",
  salto: "mais de 30 dias desde a última rodada",
  volume: "candidatos demais",
  trilha: "faxina grande demais na trilha",
};

function describeValue(k: string, v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "sim" : "não";
  if (typeof v === "number" && k.endsWith("Cents")) return money(v);
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "string") return VALUE_LABEL[v] ?? v;
  return String(v);
}

function describeDetails(d: Record<string, unknown>) {
  return Object.entries(d)
    .map(([k, v]) => {
      const label = DETAIL_LABEL[k] ?? k;
      if (typeof v === "boolean") return v ? label : `não ${label}`;
      // Mudança de configuração: { from, to } (ex.: fidelidade)
      if (v && typeof v === "object" && !Array.isArray(v) && "from" in v && "to" in v) {
        const c = v as { from: unknown; to: unknown };
        const key = k.endsWith("Cents") ? "xCents" : k;
        return `${label}: ${describeValue(key, c.from)} → ${describeValue(key, c.to)}`;
      }
      return `${label} ${describeValue(k, v)}`;
    })
    .join(" · ");
}
