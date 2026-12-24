import type { PayableCategory, PayablePayMethod, PaymentMethod } from "../../api/types";
import { isoDate } from "../../lib/format";

export const CATEGORY_LABEL: Record<PayableCategory, string> = {
  fornecedor: "Fornecedor",
  aluguel: "Aluguel",
  energia: "Energia",
  agua: "Água",
  gas: "Gás",
  salario: "Salário",
  imposto: "Imposto",
  manutencao: "Manutenção",
  outros: "Outros",
};

export const PAY_METHOD_LABEL: Record<PayablePayMethod, string> = {
  pix: "Pix",
  boleto: "Boleto",
  transferencia: "Transferência",
  cartao: "Cartão",
  dinheiro_caixa: "Dinheiro do caixa",
  dinheiro: "Dinheiro (fora do caixa)",
  outros: "Outros",
};

/** Atraso do pagamento em relação ao vencimento, em palavras. */
export function lateLabel(days: number) {
  if (days > 0) return `${days} ${days === 1 ? "dia" : "dias"} depois do vencimento`;
  if (days < 0) return `${-days} ${-days === 1 ? "dia" : "dias"} antes do vencimento`;
  return "no dia do vencimento";
}

/** Nome da forma de pagamento pelo código (cai no próprio código se não achar). */
export function methodName(methods: PaymentMethod[] | undefined, code: string) {
  return methods?.find((m) => m.code === code)?.name ?? code;
}

/** "2026-12" → primeiro e último dia do mês (AAAA-MM-DD). */
export function monthRange(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return { from: `${ym}-01`, to: isoDate(new Date(y!, m!, 0)) };
}

export function currentMonth(d = new Date()) {
  return isoDate(d).slice(0, 7);
}

/** "2026-12" → "dez/2026". */
export function monthLabel(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y!, m! - 1, 1).toLocaleDateString("pt-BR", { month: "short", year: "numeric" }).replace(". de ", "/").replace(" de ", "/");
}

export function dueLabel(days: number) {
  if (days < 0) return `venceu há ${-days} ${-days === 1 ? "dia" : "dias"}`;
  if (days === 0) return "vence hoje";
  if (days === 1) return "vence amanhã";
  return `vence em ${days} dias`;
}
