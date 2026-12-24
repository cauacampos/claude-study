import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { addDays, isoDate } from "../../lib/format";

export type Preset = "hoje" | "ontem" | "7d" | "30d" | "mes" | "mes-passado" | "tudo" | "outro";

export const PRESETS: [Preset, string][] = [
  ["hoje", "Hoje"],
  ["ontem", "Ontem"],
  ["7d", "7 dias"],
  ["30d", "30 dias"],
  ["mes", "Este mês"],
  ["mes-passado", "Mês passado"],
  ["tudo", "Todo o período"],
  ["outro", "Escolher datas"],
];

/** Período pedido à API: datas, ou tudo desde o primeiro registro (quem acha a data é a API). */
export type Range = { from: string; to: string } | { all: "true" };

/** Fuso do restaurante (o mesmo APP_TIMEZONE da API; padrão São Paulo). */
export const RESTAURANT_TZ: string = import.meta.env.VITE_APP_TIMEZONE || "America/Sao_Paulo";

/** "Agora" como data local com o dia do restaurante (meio-dia, para somar dias sem pular). */
export function restaurantNow(at = new Date()) {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: RESTAURANT_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return new Date(`${ymd}T12:00:00`);
}

/** Datas (AAAA-MM-DD, no dia do restaurante) de um atalho de período. */
export function presetRange(p: Exclude<Preset, "outro" | "tudo">, now = restaurantNow()) {
  const today = isoDate(now);
  switch (p) {
    case "hoje":
      return { from: today, to: today };
    case "ontem": {
      const y = isoDate(addDays(now, -1));
      return { from: y, to: y };
    }
    case "7d":
      return { from: isoDate(addDays(now, -6)), to: today };
    case "30d":
      return { from: isoDate(addDays(now, -29)), to: today };
    case "mes":
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case "mes-passado": {
      const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const last = new Date(now.getFullYear(), now.getMonth(), 0);
      return { from: isoDate(first), to: isoDate(last) };
    }
  }
}

/**
 * Busca um relatório; refaz quando a consulta muda e descarta respostas atrasadas. Ao trocar de
 * período ou de aba, cancela o pedido: a API para o relatório que ninguém mais vai ver.
 */
export function useReport<T>(path: string, query: Record<string, string | number> | null) {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({ key: "", data: null, error: null });
  const seq = useRef(0);
  const running = useRef<AbortController | null>(null);
  const key = query ? `${path}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString()}` : "";

  const load = useCallback(() => {
    if (!query) return;
    const n = ++seq.current;
    running.current?.abort();
    const { signal } = (running.current = new AbortController());
    setState((s) => (s.key === key ? { ...s, error: null } : { key, data: null, error: null }));
    api<T>(path, { query: Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])), signal })
      .then((data) => n === seq.current && setState({ key, data, error: null }))
      .catch((e) => n === seq.current && setState({ key, data: null, error: e instanceof Error ? e.message : "Erro ao carregar" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    load();
    return () => {
      seq.current++;
      running.current?.abort();
    };
  }, [load]);
  const fresh = state.key === key;
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, reload: load };
}

export const CHANNEL_LABEL: Record<string, string> = { mesa: "Mesa", balcao: "Balcão", delivery: "Delivery" };

export const pct = (n: number) => `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;

/** Quantidade com separador de milhar: 109.500. */
export const num = (n: number) => n.toLocaleString("pt-BR");

/** Minutos médios; null = sem horário registrado (não é "0 min"). */
export const minutes = (n: number | null) => (n === null ? "—" : n < 1 && n > 0 ? "< 1 min" : `${Math.round(n)} min`);

/** Valor curto para rótulos de gráfico (cabe em cima de uma coluna): R$ 950, 1,2 mil, 462 mil, 1,3 mi. */
export function shortMoney(cents: number) {
  const r = cents / 100;
  const short = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: n < 10 ? 1 : 0 });
  if (r >= 999_500) return `${short(r / 1_000_000)} mi`;
  if (r >= 999.5) return `${short(r / 1000)} mil`;
  return `R$ ${Math.round(r).toLocaleString("pt-BR")}`;
}
