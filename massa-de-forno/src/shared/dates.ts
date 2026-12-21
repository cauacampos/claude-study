/** Data e hora atual em ISO 8601. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Data de hoje (fuso local) no formato YYYY-MM-DD. */
export function today(): string {
  return toDateOnly(new Date());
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
