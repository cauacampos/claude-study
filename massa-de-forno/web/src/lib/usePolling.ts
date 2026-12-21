import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Busca dados agora e de novo a cada `intervalMs` (e quando a aba volta a ficar visível).
 * Guarda o último resultado bom: um erro passageiro não apaga a tela.
 */
export function usePolling<T>(load: () => Promise<T>, intervalMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  // Grava a resposta mais nova que chegar; uma mais antiga que chegue depois é ignorada
  // (não pisa em dados mais novos, e uma busca lenta não fica sem resultado).
  const seqRef = useRef(0);
  const appliedRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const d = await loadRef.current();
      if (seq < appliedRef.current) return;
      appliedRef.current = seq;
      setData(d);
      setError(null);
      setUpdatedAt(new Date());
    } catch (e) {
      if (seq < appliedRef.current) return;
      appliedRef.current = seq;
      setError(e instanceof Error ? e.message : "Erro ao carregar");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, intervalMs);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, intervalMs]);

  return { data, error, updatedAt, refresh };
}

/** Hora atual, atualizada a cada `ms`. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
