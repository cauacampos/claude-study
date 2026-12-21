import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  BarChart3,
  ChefHat,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Sun,
  UtensilsCrossed,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { ADMIN, CASHIER, can, useAuth } from "../auth/AuthContext";
import { useTheme } from "../theme/ThemeContext";
import { initials, ROLE_LABEL } from "../lib/format";
import type { Role } from "../api/types";
import { Logo } from "./Logo";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Perfis que veem o item (sem = todos). */
  roles?: Role[];
}

export const NAV: NavItem[] = [
  { to: "/", label: "Painel", icon: LayoutDashboard },
  { to: "/pedidos", label: "Pedidos", icon: ClipboardList },
  { to: "/mesas", label: "Mesas", icon: UtensilsCrossed },
  { to: "/cozinha", label: "Cozinha", icon: ChefHat },
  { to: "/estoque", label: "Estoque", icon: Package },
  { to: "/financeiro", label: "Financeiro", icon: Wallet, roles: CASHIER },
  { to: "/relatorios", label: "Relatórios", icon: BarChart3, roles: ADMIN },
];

/** Estrutura das telas logadas: barra de cima (logo, menu, tema, usuário) + conteúdo. */
export function AppLayout() {
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setMenuOpen(false), [location.pathname]);

  const items = NAV.filter((n) => !n.roles || can(user, n.roles));

  return (
    <div className="app">
      <header className="topbar">
        <button
          className="icon-btn topbar__menu"
          aria-label={menuOpen ? "Fechar menu" : "Abrir menu"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          {menuOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
        <Logo />
        <nav className={`nav ${menuOpen ? "nav--open" : ""}`} aria-label="Principal">
          {items.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"} className="nav__link">
              <Icon size={18} aria-hidden />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="topbar__actions">
          <button
            className="icon-btn"
            onClick={toggle}
            aria-label={theme === "dark" ? "Usar tema claro" : "Usar tema escuro"}
            title={theme === "dark" ? "Tema claro" : "Tema escuro"}
          >
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          {user && (
            <div className="user-chip">
              <span className="avatar" aria-hidden>
                {initials(user.name)}
              </span>
              <span className="user-chip__text">
                <strong>{user.name}</strong>
                <small>{ROLE_LABEL[user.role]}</small>
              </span>
            </div>
          )}
          <button className="icon-btn" onClick={logout} aria-label="Sair" title="Sair">
            <LogOut size={18} />
          </button>
        </div>
      </header>
      {menuOpen && <div className="nav-backdrop" onClick={() => setMenuOpen(false)} />}
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
