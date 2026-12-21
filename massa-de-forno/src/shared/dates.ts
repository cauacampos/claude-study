/** Data e hora atual em ISO 8601. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Data de hoje no fuso do restaurante (APP_TIMEZONE), no formato YYYY-MM-DD. */
export function today(): string {
  return localParts(nowIso()).date;
}

export function toDateOnly(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Soma dias a uma data YYYY-MM-DD. */
export function addDays(dateOnly: string, days: number): string {
  const [y, m, d] = dateOnly.split("-").map(Number) as [number, number, number];
  return toDateOnly(new Date(y, m - 1, d + days));
}

/**
 * Fuso horário do restaurante, usado para exibir horários (comandas,
 * relatórios). Os dados são gravados em UTC; só a exibição usa o fuso.
 */
export const APP_TIMEZONE = process.env.APP_TIMEZONE ?? "America/Sao_Paulo";

/** Data e hora no fuso do restaurante, ex.: "21/12/2026, 19:30". */
export function formatLocalDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: APP_TIMEZONE, dateStyle: "short", timeStyle: "short" });
}

/** Minutos inteiros entre dois instantes ISO (b padrão = agora). */
export function minutesBetween(a: string, b: string = nowIso()): number {
  return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60_000));
}

const partsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  weekday: "short",
});
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Data, hora e dia da semana de um instante no fuso do restaurante.
 * Ex.: 2026-12-22T01:30Z em São Paulo -> { date: "2026-12-21", hour: 22, weekday: 1 (segunda) }.
 */
export function localParts(iso: string): { date: string; hour: number; weekday: number } {
  const p = Object.fromEntries(partsFormatter.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour),
    weekday: WEEKDAYS.indexOf(p.weekday!),
  };
}
