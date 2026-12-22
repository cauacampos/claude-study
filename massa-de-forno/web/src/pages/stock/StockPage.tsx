import { useState } from "react";
import { CalendarClock, Package, ShoppingCart } from "lucide-react";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import { IngredientsTab } from "./IngredientsTab";
import { ExpiringTab } from "./ExpiringTab";
import { PurchasesTab } from "./PurchasesTab";

type Tab = "insumos" | "validades" | "compras";

const TABS: { value: Tab; label: string; icon: typeof Package }[] = [
  { value: "insumos", label: "Insumos", icon: Package },
  { value: "validades", label: "Validades", icon: CalendarClock },
  { value: "compras", label: "Compras", icon: ShoppingCart },
];

/** Estoque: insumos (entrada, saída, contagem), validades dos lotes e compras. */
export function StockPage() {
  const { user } = useAuth();
  const isAdmin = can(user, ADMIN);
  const [tab, setTab] = useState<Tab>(() => {
    const saved = sessionStorage.getItem("mdf.estoque.aba");
    return saved === "validades" || saved === "compras" ? saved : "insumos";
  });
  const choose = (t: Tab) => {
    setTab(t);
    sessionStorage.setItem("mdf.estoque.aba", t);
  };

  const switcher = (
    <div className="segmented stock-tabs" role="group" aria-label="Parte do estoque">
      {TABS.map(({ value, label, icon: Icon }) => (
        <button key={value} type="button" className="segmented__btn" aria-pressed={tab === value} onClick={() => choose(value)}>
          <Icon size={16} aria-hidden /> {label}
        </button>
      ))}
    </div>
  );

  if (tab === "insumos") return <IngredientsTab isAdmin={isAdmin} switcher={switcher} />;
  if (tab === "validades") return <ExpiringTab switcher={switcher} />;
  return <PurchasesTab isAdmin={isAdmin} switcher={switcher} />;
}
