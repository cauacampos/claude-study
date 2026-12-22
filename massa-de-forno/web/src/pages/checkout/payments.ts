import type { PaymentInput, PaymentMethod } from "../../api/types";
import { parseMoney } from "../pos/cart";

/** Uma forma de pagamento sendo lançada (os valores ficam como o usuário digitou). */
export interface PayLine {
  id: number;
  method: string;
  amount: string;
  /** Dinheiro: quanto o cliente entregou (para calcular o troco). */
  received: string;
  /** Formas sem prazo fixo ("Outros"): quando o dinheiro entra. */
  dueDate: string;
  /** Valor da parte posto por "Usar uma parte" (conta como uma pessoa paga se não for mudado). */
  shareCents?: number;
}

/** 5790 → "57,90" (para preencher campos de valor). */
export function centsToInput(cents: number) {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** Centavos de uma linha; null se o valor digitado não é válido. */
export function lineCents(l: PayLine): number | null {
  return parseMoney(l.amount);
}

/** Troco de uma linha em dinheiro (0 se não informou quanto recebeu ou recebeu menos). */
export function changeOf(l: PayLine): number {
  const amount = parseMoney(l.amount);
  const received = l.received.trim() ? parseMoney(l.received) : null;
  if (amount === null || received === null) return 0;
  return Math.max(0, received - amount);
}

/** Divide igualmente; os centavos que sobram vão para as primeiras partes (como na API). */
export function splitShares(totalCents: number, people: number): number[] {
  const base = Math.floor(totalCents / people);
  const extra = totalCents - base * people;
  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Linhas → corpo para a API (prazo só nas formas que pedem). */
export function toPayments(lines: PayLine[], methods: PaymentMethod[]): PaymentInput[] {
  return lines.map((l) => {
    const m = methods.find((x) => x.code === l.method);
    return {
      method: l.method,
      amountCents: parseMoney(l.amount) ?? 0,
      ...(m && m.settlementDays === null ? { dueDate: l.dueDate } : {}),
    };
  });
}
