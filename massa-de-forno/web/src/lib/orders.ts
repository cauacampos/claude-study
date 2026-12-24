import type { Order } from "../api/types";
import { ORDER_STATUS_LABEL } from "./format";

/**
 * Pedido do cliente (QR ou site) que ainda espera a equipe: nenhum item foi à cozinha, nem um que
 * depois foi cancelado (troca de prato). Mesma regra de `wasAccepted` na API.
 */
export function isWaitingCustomerOrder(o: Order) {
  const accepted = o.items.some((i) => i.times?.sentAt || i.children.some((c) => c.times?.sentAt));
  const items = o.items.filter((i) => i.status !== "cancelado");
  return o.source === "cliente" && o.status === "aberto" && !accepted && items.length > 0 && items.every((i) => i.status === "pendente");
}

/** A cozinha está com algum item deste pedido (na fila ou em preparo): é o que a tela dela mostra. */
export function isInKitchen(o: Order) {
  return o.items
    .flatMap((i) => (i.children.length ? i.children : [i]))
    .some((i) => i.status === "na_fila" || i.status === "em_preparo");
}

/** Situação do pedido para a equipe; o que espera confirmação não aparece só como "Aberto". */
export function orderStatusLabel(o: Order) {
  return isWaitingCustomerOrder(o) ? "A confirmar" : (ORDER_STATUS_LABEL[o.status] ?? o.status);
}

const TONE: Record<string, "info" | "warn" | "ok" | "neutral" | "money" | "danger"> = {
  aberto: "neutral",
  em_preparo: "warn",
  pronto: "ok",
  entregue: "info",
  fechado: "money",
  cancelado: "danger",
};

/** Cor do selo da situação (`chip--…`): igual em todas as telas; "A confirmar" pede ação. */
export function orderStatusTone(o: Order) {
  return isWaitingCustomerOrder(o) ? "warn" : (TONE[o.status] ?? "neutral");
}
