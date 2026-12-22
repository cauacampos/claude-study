import { useSearchParams } from "react-router-dom";
import { ClipboardList, ShoppingCart } from "lucide-react";
import { PosPage } from "../pos/PosPage";
import { OrdersTrackTab } from "./OrdersTrackTab";

type Tab = "novo" | "acompanhar";

/**
 * Pedidos: "Novo pedido" (o PDV) e "Acompanhar" (lista dos pedidos já lançados, com o
 * detalhe e as ações de cada um). A aba fica na URL (?aba=acompanhar) para o voltar do
 * navegador funcionar; /pedidos?mesa=<id> (vindo de Mesas) sempre abre o PDV.
 */
export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("aba") === "acompanhar" && !params.get("mesa") ? "acompanhar" : "novo";
  const choose = (t: Tab) => setParams(t === "acompanhar" ? { aba: "acompanhar" } : {});

  return (
    <div className="orders-page">
      <div className="segmented segmented--2 orders-tabs" role="group" aria-label="Parte dos pedidos">
        <button type="button" className="segmented__btn" aria-pressed={tab === "novo"} onClick={() => choose("novo")}>
          <ShoppingCart size={16} aria-hidden /> Novo pedido
        </button>
        <button type="button" className="segmented__btn" aria-pressed={tab === "acompanhar"} onClick={() => choose("acompanhar")}>
          <ClipboardList size={16} aria-hidden /> Acompanhar
        </button>
      </div>
      {tab === "novo" ? <PosPage key={params.get("mesa") ?? "pdv"} /> : <OrdersTrackTab />}
    </div>
  );
}
