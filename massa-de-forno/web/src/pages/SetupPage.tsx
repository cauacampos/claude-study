import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { ArrowLeft, Store, UserPlus } from "lucide-react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { PasswordInput } from "../components/PasswordInput";
import { ThemeToggle } from "../components/ThemeToggle";
import { normalizeUsername, passwordError, usernameError } from "../lib/validation";

/**
 * Primeiro acesso: com o sistema ainda sem usuários, cria a conta do dono.
 * Depois disso a equipe é cadastrada pelo dono/gerente na tela Usuários.
 */
export function SetupPage() {
  const { user, adoptSession } = useAuth();
  const navigate = useNavigate();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    api<{ available: boolean }>("/auth/setup")
      .then((r) => setAvailable(r.available))
      .catch((e) => setError(e.message));
  }, []);

  if (user) return <Navigate to="/painel" replace />;

  const errors = {
    name: name.trim() ? null : "Informe seu nome",
    username: usernameError(username),
    password: passwordError(password, confirm),
  };
  const invalid = Object.values(errors).some(Boolean);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (invalid) return;
    setError(null);
    setSending(true);
    try {
      const u = normalizeUsername(username);
      // O setup já abre a sessão (cookie): usa ela, sem um segundo login (que deixaria a
      // primeira sessão órfã no banco até vencer).
      await api("/auth/setup", { method: "POST", body: { name: name.trim(), username: u, password } });
      await adoptSession();
      navigate("/painel", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível criar a conta");
      setSending(false);
    }
  }

  return (
    <div className="login">
      <ThemeToggle className="login__theme" />
      {available === false ? (
        <div className="card login__card">
          <Logo large />
          <div>
            <h1>O sistema já está configurado</h1>
            <p className="muted">
              A conta do dono já existe. Entre com seu usuário; se você ainda não tem acesso, peça ao dono ou
              gerente para cadastrar você.
            </p>
          </div>
          <Link to="/login" className="btn btn--primary btn--block">
            <ArrowLeft size={18} aria-hidden /> Ir para o login
          </Link>
        </div>
      ) : (
        <form className="card login__card login__card--wide" onSubmit={submit} noValidate>
          <Logo large />
          <div>
            <p className="eyebrow">
              <Store size={14} aria-hidden /> Primeiro acesso
            </p>
            <h1>Crie a conta do dono</h1>
            <p className="muted">
              Esta conta administra tudo: cardápio, estoque, financeiro e o cadastro da equipe.
            </p>
          </div>
          <label className="field">
            <span>Seu nome</span>
            <input
              name="name"
              autoComplete="name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={touched && !!errors.name}
            />
            {touched && errors.name && <small className="field__error">{errors.name}</small>}
          </label>
          <label className="field">
            <span>Usuário (para entrar)</span>
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              placeholder="ex.: maria"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              aria-invalid={touched && !!errors.username}
            />
            {touched && errors.username && <small className="field__error">{errors.username}</small>}
          </label>
          <div className="field-row">
            <label className="field">
              <span>Senha</span>
              <PasswordInput
                name="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={touched && password.length < 6}
              />
            </label>
            <label className="field">
              <span>Confirmar senha</span>
              <PasswordInput
                name="confirm"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                aria-invalid={touched && !!errors.password}
              />
            </label>
          </div>
          {touched && errors.password ? (
            <small className="field__error">{errors.password}</small>
          ) : (
            <small className="muted">Mínimo de 6 caracteres.</small>
          )}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn--primary btn--block" disabled={sending || available === null}>
            <UserPlus size={18} aria-hidden />
            {sending ? "Criando…" : "Criar conta e entrar"}
          </button>
          <p className="login__foot muted">
            Já tem conta? <Link to="/login">Entrar</Link>
          </p>
        </form>
      )}
    </div>
  );
}
