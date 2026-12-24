import { useSearchParams } from "react-router-dom";
import { ClipboardList, Globe, ShoppingCart } from "lucide-react";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import { PosPage } from "../pos/PosPage";
import { OrdersTrackTab } from "./OrdersTrackTab";
import { OnlineSettingsTab } from "./OnlineSettingsTab";

type Tab = "novo" | "acompanhar" | "site";

/**
 * Pedidos: "Novo pedido" (o PDV), "Acompanhar" (lista dos pedidos já lançados, com o
 * detalhe e as ações de cada um) e, para dono e gerente, "Site" (pedido online pelo
 * cardápio: taxa, mínimo, pausar e cupons). A aba fica na URL (?aba=...) para o voltar do
 * navegador funcionar; /pedidos?mesa=<id> (vindo de Mesas) sempre abre o PDV.
 */
export function OrdersPage() {
  const { user } = useAuth();
  const isAdmin = can(user, ADMIN);
  const [params, setParams] = useSearchParams();
  const asked = params.get("aba");
  const tab: Tab = params.get("mesa") ? "novo" : asked === "acompanhar" ? "acompanhar" : asked === "site" && isAdmin ? "site" : "novo";
  const choose = (t: Tab) => setParams(t === "novo" ? {} : { aba: t });

  return (
    <div className="orders-page">
      <div className={`segmented ${isAdmin ? "" : "segmented--2"} orders-tabs`} role="group" aria-label="Parte dos pedidos">
        <button type="button" className="segmented__btn" aria-pressed={tab === "novo"} onClick={() => choose("novo")}>
          <ShoppingCart size={16} aria-hidden /> Novo pedido
        </button>
        <button type="button" className="segmented__btn" aria-pressed={tab === "acompanhar"} onClick={() => choose("acompanhar")}>
          <ClipboardList size={16} aria-hidden /> Acompanhar
        </button>
        {isAdmin && (
          <button type="button" className="segmented__btn" aria-pressed={tab === "site"} onClick={() => choose("site")}>
            <Globe size={16} aria-hidden /> Site
          </button>
        )}
      </div>
      {tab === "novo" ? <PosPage key={params.get("mesa") ?? "pdv"} /> : tab === "acompanhar" ? <OrdersTrackTab /> : <OnlineSettingsTab />}
    </div>
  );
}
