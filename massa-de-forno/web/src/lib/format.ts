const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/** Centavos → "R$ 1.234,56". */
export function money(cents: number) {
  return brl.format(cents / 100);
}

/** Data local no formato da API (AAAA-MM-DD). */
export function isoDate(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "2026-12-24" → "24/12/2026". */
export function brDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** Horário ISO (UTC) → "24/12/2026" no dia local (depois das 21h ainda é o mesmo dia aqui). */
export function brDateTime(iso: string) {
  return new Date(iso).toLocaleDateString("pt-BR");
}

/** Dias até uma data AAAA-MM-DD (negativo = já passou), pelo dia local. */
export function daysUntil(iso: string, now = new Date()) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const target = new Date(y!, m! - 1, d!).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((target - today) / 86_400_000);
}

/** "1,5" / "R$ 1.234,56" → centavos; vazio ou inválido → null. */
export function parseCents(text: string): number | null {
  if (text.includes("-")) return null;
  const t = text.replace(/[^\d,.]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** Centavos → "1234,56" para preencher um campo. */
export function centsInput(cents: number) {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function addDays(d: Date, days: number) {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

export function greeting(d: Date) {
  const h = d.getHours();
  if (h < 12) return "Bom dia";
  if (h < 18) return "Boa tarde";
  return "Boa noite";
}

/** Minutos desde um horário ISO, em texto curto ("agora", "12 min", "1 h 05"). */
export function since(iso: string, now: Date) {
  const min = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60000));
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

export function firstName(name: string) {
  return name.trim().split(/\s+/)[0] ?? name;
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export const ROLE_LABEL: Record<string, string> = {
  dono: "Dono",
  gerente: "Gerente",
  caixa: "Caixa",
  garcom: "Garçom",
  cozinha: "Cozinha",
};

export const ORDER_STATUS_LABEL: Record<string, string> = {
  aberto: "Aberto",
  em_preparo: "Em preparo",
  pronto: "Pronto",
  entregue: "Entregue",
  fechado: "Pago",
  cancelado: "Cancelado",
};
