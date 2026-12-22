const qtyFmt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });

/** 1.5 + "kg" → "1,5 kg". */
export function qty(n: number, unit?: string) {
  return unit ? `${qtyFmt.format(n)} ${unit}` : qtyFmt.format(n);
}

/** "1,5" / "1.5" → 1.5; vazio ou inválido → null. */
export function parseQty(text: string): number | null {
  const t = text.trim().replace(/\s/g, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** "2026-12-24" → "24/12/2026". */
export function brDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

export function expiryLabel(days: number | null) {
  if (days === null) return "sem validade";
  if (days < 0) return `vencido há ${-days} ${-days === 1 ? "dia" : "dias"}`;
  if (days === 0) return "vence hoje";
  if (days === 1) return "vence amanhã";
  return `vence em ${days} dias`;
}

export const MOVEMENT_LABEL: Record<string, string> = {
  entrada: "Entrada",
  saida: "Saída",
  ajuste: "Contagem",
  consumo: "Vendas",
};

export const PURCHASE_STATUS_LABEL: Record<string, string> = {
  rascunho: "Rascunho",
  enviado: "Enviado",
  recebido: "Recebido",
  cancelado: "Cancelado",
};

/** Dias até uma data AAAA-MM-DD (negativo = já passou), pelo dia local. */
export function daysUntil(iso: string, now = new Date()) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const target = new Date(y!, m! - 1, d!).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((target - today) / 86_400_000);
}
