import { useMemo, useState, type ReactNode } from "react";
import { Layers, Search } from "lucide-react";
import type { PublicMenuItem } from "../api/types";
import { money } from "../lib/format";
import { categoryIcon, categoryLabel } from "../lib/menu";

const ALL = "__todos";

/** Sem acento e minúsculo: "lasanha" acha "Lasanha", "pure" acha "Purê". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/**
 * Cardápio para o cliente (página inicial e QR code da mesa): busca, categorias e os cards.
 * `actions` desenha os botões de cada card (no QR: quantidade / montar combo).
 */
export function MenuBrowser(props: {
  items: PublicMenuItem[] | null;
  error: string | null;
  onRetry: () => void;
  title: ReactNode;
  intro: ReactNode;
  actions?: (item: PublicMenuItem) => ReactNode;
  /** Quantos deste item já estão no pedido (destaca o card). */
  inCart?: (item: PublicMenuItem) => number;
}) {
  const { items, actions, inCart } = props;
  const [category, setCategory] = useState(ALL);
  const [q, setQ] = useState("");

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
    <>
      <section className="public__hero">
        <div>
          <h1>{props.title}</h1>
          <p className="muted">{props.intro}</p>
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

      {props.error ? (
        <div className="alert public__error" role="alert">
          <p>{props.error}</p>
          <button type="button" className="btn btn--small" onClick={props.onRetry}>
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
            const n = inCart?.(p) ?? 0;
            return (
              <article key={p.id} className={`card product ${actions ? "" : "product--static"} ${n ? "product--in" : ""}`}>
                <div className="product__body">
                  <span className="product__icon" aria-hidden>
                    <Icon size={26} />
                    {n > 0 && <span className="product__badge">{n}</span>}
                  </span>
                  <span className="product__category">{categoryLabel(p.category)}</span>
                  <h2 className="product__name">{p.name}</h2>
                  {p.description && <p className="product__desc product__desc--full">{p.description}</p>}
                  {p.comboGroups.length > 0 && (
                    <ul className="combo-groups">
                      {p.comboGroups.map((g, i) => (
                        <li key={i}>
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
                  {actions?.(p)}
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
