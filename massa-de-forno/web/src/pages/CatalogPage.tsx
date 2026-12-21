import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Layers, LayoutDashboard, LogIn, Search } from "lucide-react";
import { api } from "../api/client";
import type { PublicMenuItem } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { ThemeToggle } from "../components/ThemeToggle";
import { money } from "../lib/format";
import { categoryIcon, categoryLabel } from "../lib/menu";

const ALL = "__todos";

/** Sem acento e minúsculo: "lasanha" acha "Lasanha", "pure" acha "Purê". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Página inicial: cardápio aberto aos clientes, sem login. A equipe entra pelo link no topo. */
export function CatalogPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<PublicMenuItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState(ALL);
  const [q, setQ] = useState("");

  function load() {
    setError(null);
    api<PublicMenuItem[]>("/public/menu")
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar o cardápio"));
  }
  useEffect(load, []);

  const categories = useMemo(() => [...new Set((items ?? []).map((p) => p.category))], [items]);
  const visible = useMemo(() => {
    const term = fold(q.trim());
    return (items ?? []).filter(
      (p) =>
        (category === ALL || p.category === category) &&
        (!term || fold(`${p.name} ${p.description ?? ""}`).includes(term)),
    );
  }, [items, category, q]);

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
        <section className="public__hero">
          <div>
            <h1>Cardápio</h1>
            <p className="muted">Massas feitas no forno, na hora. Escolha com calma e faça o pedido com o garçom ou no balcão.</p>
          </div>
          <label className="search public__search">
            <Search size={16} aria-hidden />
            <input
              type="search"
              placeholder="Buscar prato ou bebida"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Buscar no cardápio"
            />
          </label>
        </section>

        {categories.length > 1 && (
          <div className="chips-scroll" role="group" aria-label="Categorias">
            {[ALL, ...categories].map((c) => {
              const n = (items ?? []).filter((p) => c === ALL || p.category === c).length;
              const Icon = c === ALL ? Layers : categoryIcon(c, "simples");
              return (
                <button key={c} type="button" aria-pressed={category === c} className="cat-tab" onClick={() => setCategory(c)}>
                  <Icon size={16} aria-hidden />
                  {c === ALL ? "Todos" : categoryLabel(c)}
                  <span className="tab__count">{n}</span>
                </button>
              );
            })}
          </div>
        )}

        {error ? (
          <div className="alert public__error" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn--small" onClick={load}>
              Tentar de novo
            </button>
          </div>
        ) : !items ? (
          <div className="product-grid" aria-busy="true">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="card skeleton skeleton--product" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <p className="empty">{items.length ? "Nada encontrado no cardápio." : "O cardápio ainda está sendo preparado."}</p>
        ) : (
          <div className="product-grid">
            {visible.map((p) => {
              const Icon = categoryIcon(p.category, p.kind);
              return (
                <article key={p.id} className="card product product--static">
                  <div className="product__body">
                    <span className="product__icon" aria-hidden>
                      <Icon size={26} />
                    </span>
                    <span className="product__category">{categoryLabel(p.category)}</span>
                    <h2 className="product__name">{p.name}</h2>
                    {p.description && <p className="product__desc">{p.description}</p>}
                    {p.comboGroups.length > 0 && (
                      <ul className="combo-groups">
                        {p.comboGroups.map((g) => (
                          <li key={g.name}>
                            <strong>
                              {g.name}
                              {g.chooseQuantity > 1 ? ` (escolha ${g.chooseQuantity})` : ""}:
                            </strong>{" "}
                            {g.options
                              .map((o) => (o.extraPriceCents ? `${o.name} (+${money(o.extraPriceCents)})` : o.name))
                              .join(", ")}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <footer className="product__foot">
                    <span className="product__price">{money(p.priceCents)}</span>
                  </footer>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
