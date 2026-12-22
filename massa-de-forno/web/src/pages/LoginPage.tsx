import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { LogIn } from "lucide-react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { PasswordInput } from "../components/PasswordInput";
import { ThemeToggle } from "../components/ThemeToggle";
import { PrivacyLink } from "./PrivacyNoticePage";

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);

  // Sistema sem nenhum usuário: o primeiro passo é criar a conta do dono.
  useEffect(() => {
    api<{ available: boolean }>("/auth/setup")
      .then((r) => setNeedsSetup(r.available))
      .catch(() => undefined);
  }, []);

  const from = (location.state as { from?: string } | null)?.from ?? "/painel";
  if (user) return <Navigate to={from} replace />;
  if (needsSetup) return <Navigate to="/primeiro-acesso" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      await login(username, password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível entrar");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="login">
      <ThemeToggle className="login__theme" />
      <form className="card login__card" onSubmit={submit} noValidate>
        <Logo large />
        <div>
          <h1>Entrar</h1>
          <p className="muted">Use o usuário e a senha cadastrados para você.</p>
        </div>
        <label className="field">
          <span>Usuário</span>
          <input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoFocus
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Senha</span>
          <PasswordInput
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn--primary btn--block" disabled={sending || !username || !password}>
          <LogIn size={18} aria-hidden />
          {sending ? "Entrando…" : "Entrar"}
        </button>
        <p className="login__foot muted">
          Ainda não tem acesso? Peça ao dono ou gerente para cadastrar você.
          <br />
          Sistema novo? <Link to="/primeiro-acesso">Primeiro acesso</Link>
          <br />
          <Link to="/">Ver o cardápio</Link>
        </p>
        <PrivacyLink />
      </form>
    </div>
  );
}
