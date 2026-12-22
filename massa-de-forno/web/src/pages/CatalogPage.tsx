import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { LayoutDashboard, LogIn } from "lucide-react";
import { api } from "../api/client";
import type { PublicMenuItem } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { MenuBrowser } from "../components/MenuBrowser";
import { ThemeToggle } from "../components/ThemeToggle";
import { PrivacyLink } from "./PrivacyNoticePage";

/** Página inicial: cardápio aberto aos clientes, sem login. A equipe entra pelo link no topo. */
export function CatalogPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<PublicMenuItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    setError(null);
    api<PublicMenuItem[]>("/public/menu")
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar o cardápio"));
  }
  useEffect(load, []);

  return (
    <div className="public">
      <header className="topbar public__bar">
        <Link to="/" className="public__home" aria-label="Massa de Forno — cardápio">
          <Logo />
        </Link>
        <div className="topbar__actions">
          <ThemeToggle />
          {user ? (
            <Link to="/painel" className="btn btn--small">
              <LayoutDashboard size={16} aria-hidden /> Ir para o painel
            </Link>
          ) : (
            <Link to="/login" className="btn btn--small btn--ghost">
              <LogIn size={16} aria-hidden /> Área da equipe
            </Link>
          )}
        </div>
      </header>

      <main className="content public__content">
        <MenuBrowser
          items={items}
          error={error}
          onRetry={load}
          title="Cardápio"
          intro="Massas feitas no forno, na hora. Escolha com calma e faça o pedido com o garçom ou no balcão."
        />
        <PrivacyLink />
      </main>
    </div>
  );
}
