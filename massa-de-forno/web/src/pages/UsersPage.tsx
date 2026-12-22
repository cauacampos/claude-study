import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { LockOpen, Pencil, Search, ShieldAlert, UserPlus, Users } from "lucide-react";
import { api, ApiError } from "../api/client";
import type { BlockedNetwork, Role, StaffUser } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Modal } from "../components/Modal";
import { PasswordInput } from "../components/PasswordInput";
import { initials, ROLE_LABEL } from "../lib/format";
import { normalizeUsername, passwordError, usernameError } from "../lib/validation";
import { RESTAURANT_TZ } from "./reports/period";

const ROLES: { value: Role; hint: string }[] = [
  { value: "dono", hint: "tudo, inclusive cadastrar outros donos" },
  { value: "gerente", hint: "tudo: cadastros, caixa/garçom/cozinha, financeiro e relatórios" },
  { value: "caixa", hint: "pedidos, mesas e receber pagamentos" },
  { value: "garcom", hint: "abrir mesas e lançar pedidos" },
  { value: "cozinha", hint: "fila da cozinha e estoque" },
];

/** Contas que só o dono cria/altera (mesma lista da API). */
const OWNER_MANAGED: Role[] = ["dono", "gerente"];

type Editing = { mode: "new" } | { mode: "edit"; user: StaffUser };

/** Cadastro da equipe (dono e gerente). */
export function UsersPage() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<StaffUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [q, setQ] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [networks, setNetworks] = useState<BlockedNetwork[] | null>(null);
  const [networksError, setNetworksError] = useState<string | null>(null);

  const loadNetworks = useCallback(() => {
    api<BlockedNetwork[]>("/users/blocked-networks")
      .then((n) => {
        setNetworks(n);
        setNetworksError(null);
      })
      .catch((e) => {
        setNetworks(null);
        setNetworksError(e instanceof Error ? e.message : "erro desconhecido");
      });
  }, []);

  const load = useCallback(() => {
    api<StaffUser[]>("/users")
      .then((u) => {
        setUsers(u);
        setError(null);
      })
      .catch((e) => setError(e.message));
    loadNetworks();
  }, [loadNetworks]);

  useEffect(load, [load]);

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    const all = users ?? [];
    return term
      ? all.filter((u) => `${u.name} ${u.username} ${ROLE_LABEL[u.role]}`.toLowerCase().includes(term))
      : all;
  }, [users, q]);

  // Só o dono mexe em contas de dono e de gerente (regra da API, OWNER_MANAGED_ROLES).
  const canEdit = (u: StaffUser) => me!.role === "dono" || !OWNER_MANAGED.includes(u.role);
  const lockedHint = "Só o dono altera contas de dono e gerente";

  // Limpa os bloqueios de login (muitas senhas erradas). Mesma regra da API: dono/gerente,
  // e conta de dono ou gerente só pelo dono.
  async function unlock(u: StaffUser) {
    try {
      await api(`/users/${u.id}/unlock`, { method: "POST" });
      setError(null);
      setNotice(
        `Bloqueios de login de ${u.name} limpos. Se a rede inteira estiver bloqueada, libere-a em "Redes bloqueadas".`,
      );
      setTimeout(() => setNotice(null), 8000);
      loadNetworks();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível desbloquear");
    }
  }

  // Libera uma rede bloqueada (muitas tentativas de login erradas do mesmo lugar).
  async function unblock(n: BlockedNetwork) {
    // Rede que não é a deste aparelho pode ser de quem está tentando adivinhar senhas.
    if (
      !n.current &&
      !window.confirm(
        `A rede ${n.ip} não é a deste aparelho. Se não for do restaurante, liberar permite novas tentativas de senha vindas dela. Liberar mesmo assim?`,
      )
    ) {
      return;
    }
    try {
      await api("/users/blocked-networks/unblock", { method: "POST", body: { ip: n.ip } });
      setError(null);
      setNotice(
        `Rede ${n.ip} liberada. Quem ainda tiver bloqueio próprio precisa do botão Desbloquear no usuário (conta de dono ou gerente, só pelo dono).`,
      );
      setTimeout(() => setNotice(null), 6000);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        // O bloqueio venceu entre a lista e o clique: para quem está na rede, já está liberada.
        setError(null);
        setNotice(`A rede ${n.ip} já estava liberada.`);
        setTimeout(() => setNotice(null), 6000);
      } else {
        setError(e instanceof Error ? e.message : "Não foi possível liberar a rede");
      }
    }
    loadNetworks();
  }

  function saved(msg: string) {
    setEditing(null);
    setNotice(msg);
    load();
    setTimeout(() => setNotice(null), 4000);
  }

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1>
            <Users size={24} aria-hidden /> Usuários
          </h1>
          <p className="muted">Cadastre quem trabalha no restaurante e defina o que cada um pode fazer.</p>
        </div>
        <button className="btn btn--primary" onClick={() => setEditing({ mode: "new" })}>
          <UserPlus size={18} aria-hidden /> Novo usuário
        </button>
      </header>

      {notice && (
        <p className="alert alert--ok" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <section className="card users">
        <label className="search users__search">
          <Search size={16} aria-hidden />
          <input
            type="search"
            placeholder="Buscar por nome, usuário ou perfil"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Buscar"
          />
        </label>
        {!users ? (
          <ul className="users__list">
            {[0, 1, 2].map((i) => (
              <li key={i} className="skeleton skeleton--row" />
            ))}
          </ul>
        ) : list.length === 0 ? (
          <p className="empty">Nenhum usuário encontrado.</p>
        ) : (
          <ul className="users__list">
            <li className="users__row users__row--head" aria-hidden>
              <span>Nome</span>
              <span>Perfil</span>
              <span>Situação</span>
              <span>Último acesso</span>
              <span />
            </li>
            {list.map((u) => (
              <li key={u.id} className={`users__row ${u.active ? "" : "users__row--inactive"}`}>
                <span className="users__who">
                  <span className="avatar" aria-hidden>
                    {initials(u.name)}
                  </span>
                  <span className="row__main">
                    <strong>
                      {u.name}
                      {u.id === me!.id && <span className="muted"> (você)</span>}
                    </strong>
                    <small>@{u.username}</small>
                  </span>
                </span>
                <span>
                  <span className={`chip chip--role-${u.role}`}>{ROLE_LABEL[u.role]}</span>
                </span>
                <span>
                  <span className={`chip ${u.active ? "chip--ok" : "chip--danger"}`}>
                    {u.active ? "Ativo" : "Desativado"}
                  </span>
                </span>
                <span className="users__last muted small">
                  {u.lastLoginAt
                    ? new Date(u.lastLoginAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
                    : "nunca entrou"}
                </span>
                <span className="users__actions">
                  <button
                    className="icon-btn"
                    onClick={() => setEditing({ mode: "edit", user: u })}
                    disabled={!canEdit(u)}
                    aria-label={`Editar ${u.name}`}
                    title={canEdit(u) ? "Editar" : lockedHint}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => unlock(u)}
                    disabled={!canEdit(u)}
                    aria-label={`Desbloquear login de ${u.name}`}
                    title={canEdit(u) ? "Desbloquear login" : lockedHint}
                  >
                    <LockOpen size={16} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card networks" aria-labelledby="networks-title">
        <div className="networks__head">
          <h2 id="networks-title">
            <ShieldAlert size={18} aria-hidden /> Redes bloqueadas
          </h2>
          <button className="btn btn--ghost btn--small" onClick={loadNetworks}>
            Atualizar
          </button>
        </div>
        <p className="muted small">
          Depois de muitas senhas erradas vindas do mesmo lugar, o login fica bloqueado nessa rede por
          15 minutos para quem entra de um aparelho novo. Se for o Wi-Fi do restaurante, libere aqui.
        </p>
        {networksError ? (
          <p className="alert" role="alert">
            Não foi possível carregar as redes bloqueadas ({networksError}). Tente "Atualizar".
          </p>
        ) : networks === null ? null : networks.length === 0 ? (
          <p className="empty empty--small">Nenhuma rede bloqueada agora.</p>
        ) : (
          <ul className="networks__list">
            {networks.map((n) => (
              <li key={n.ip} className="networks__row">
                <span className="row__main">
                  <strong>
                    {n.ip}
                    {n.current && <span className="chip chip--warn networks__chip">esta rede</span>}
                  </strong>
                  <small className="muted">
                    bloqueada até{" "}
                    {new Date(n.lockedUntil).toLocaleTimeString("pt-BR", {
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone: RESTAURANT_TZ,
                    })}
                  </small>
                </span>
                <button className="btn btn--small" onClick={() => unblock(n)}>
                  <LockOpen size={14} aria-hidden /> Liberar
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing && (
        <UserForm
          editing={editing}
          meId={me!.id}
          meIsOwner={me!.role === "dono"}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
    </div>
  );
}

function UserForm(props: {
  editing: Editing;
  meId: number;
  meIsOwner: boolean;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const existing = props.editing.mode === "edit" ? props.editing.user : null;
  const isSelf = existing?.id === props.meId;
  const [name, setName] = useState(existing?.name ?? "");
  const [username, setUsername] = useState(existing?.username ?? "");
  const [role, setRole] = useState<Role>(existing?.role ?? "garcom");
  const [active, setActive] = useState(existing?.active ?? true);
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  // Perfis dono e gerente só aparecem como opção para o dono.
  const roles = ROLES.filter((r) => props.meIsOwner || !OWNER_MANAGED.includes(r.value));
  const errors = {
    name: name.trim() ? null : "Informe o nome",
    username: existing ? null : usernameError(username),
    // Na edição a senha é opcional: em branco mantém a atual.
    password: existing && !password ? null : passwordError(password),
  };
  const invalid = Object.values(errors).some(Boolean);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (invalid) return;
    setSending(true);
    setError(null);
    try {
      if (existing) {
        const body: Record<string, unknown> = { name: name.trim() };
        if (!isSelf) {
          body.role = role;
          body.active = active;
        }
        if (password) body.password = password;
        await api(`/users/${existing.id}`, { method: "PATCH", body });
        props.onSaved(`${name.trim()} atualizado.`);
      } else {
        const u = normalizeUsername(username);
        await api("/users", { method: "POST", body: { name: name.trim(), username: u, password, role } });
        props.onSaved(`${name.trim()} cadastrado. Ele já pode entrar com o usuário "${u}".`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar");
      setSending(false);
    }
  }

  return (
    <Modal title={existing ? `Editar ${existing.name}` : "Novo usuário"} onClose={props.onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <label className="field">
          <span>Nome</span>
          <input value={name} onChange={(e) => setName(e.target.value)} aria-invalid={touched && !!errors.name} />
          {touched && errors.name && <small className="field__error">{errors.name}</small>}
        </label>
        <label className="field">
          <span>Usuário (para entrar)</span>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={!!existing}
            autoCapitalize="none"
            placeholder="ex.: joao"
            aria-invalid={touched && !!errors.username}
          />
          {existing ? (
            <small className="muted">O usuário não muda depois de criado.</small>
          ) : (
            touched && errors.username && <small className="field__error">{errors.username}</small>
          )}
        </label>
        <fieldset className="field roles" disabled={isSelf}>
          <legend>Perfil</legend>
          <div className="roles__grid">
            {roles.map((r) => (
              <label key={r.value} className={`role-option ${role === r.value ? "role-option--on" : ""}`}>
                <input
                  type="radio"
                  name="role"
                  value={r.value}
                  checked={role === r.value}
                  onChange={() => setRole(r.value)}
                />
                <strong>{ROLE_LABEL[r.value]}</strong>
                <small>{r.hint}</small>
              </label>
            ))}
          </div>
          {isSelf && <small className="muted">Você não pode mudar o seu próprio perfil.</small>}
        </fieldset>
        <label className="field">
          <span>{existing ? "Nova senha (deixe em branco para manter)" : "Senha inicial"}</span>
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={touched && !!errors.password}
          />
          {touched && errors.password ? (
            <small className="field__error">{errors.password}</small>
          ) : (
            !existing && <small className="muted">Mínimo de 6 caracteres. Passe para a pessoa trocar depois.</small>
          )}
        </label>
        {existing && !isSelf && (
          <label className="switch">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span className="switch__track" aria-hidden />
            <span>
              <strong>{active ? "Ativo" : "Desativado"}</strong>
              <small className="muted"> — desativado não consegue entrar</small>
            </span>
          </label>
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="btn" onClick={props.onClose}>
            Cancelar
          </button>
          <button className="btn btn--primary" disabled={sending}>
            {sending ? "Salvando…" : existing ? "Salvar" : "Cadastrar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
