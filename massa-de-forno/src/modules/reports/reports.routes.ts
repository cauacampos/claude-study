import { Router, type Request, type Response } from "express";
import { ADMIN } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";
import type { ReportsService } from "./reports.service.js";

/**
 * Os relatórios de período aceitam ?from=AAAA-MM-DD&to=AAAA-MM-DD (padrão: hoje; até um ano) ou
 * ?all=true (do primeiro registro até hoje), no fuso do restaurante.
 */
export function reportsRoutes(service: ReportsService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  const q = (query: unknown) => query as Record<string, string>;
  /** Período longo leva alguns segundos: se a tela desistiu (trocou de aba, fechou), o relatório para. */
  const stoppable = (run: (query: Record<string, string>, signal: AbortSignal) => Promise<unknown>) => async (req: Request, res: Response) => {
    const stop = new AbortController();
    res.on("close", () => stop.abort());
    try {
      res.json(await run(q(req.query), stop.signal));
    } catch (err) {
      if (!stop.signal.aborted) throw err;
    }
  };
  r.get("/period", (req, res) => {
    res.json(service.range(q(req.query)));
  });
  r.get("/summary", stoppable((query, signal) => service.summary(query, signal)));
  // Mais/menos vendidos e curva ABC
  r.get("/products", stoppable((query, signal) => service.products(query, signal)));
  r.get("/cmv", stoppable((query, signal) => service.cmv(query, signal)));
  r.get("/sales-by-time", stoppable((query, signal) => service.salesByTime(query, signal)));
  r.get("/waiters", stoppable((query, signal) => service.waiters(query, signal)));
  r.get("/prep-times", stoppable((query, signal) => service.prepTimes(query, signal)));
  r.get("/losses", (req, res) => {
    res.json(service.losses(q(req.query)));
  });
  // ?month=2027-01 (padrão: mês atual) ou ?from=&to=
  r.get("/dre", stoppable((query, signal) => service.dre(query, signal)));
  // ?days=30&openingBalanceCents=500000
  r.get("/cash-flow", (req, res) => {
    res.json(service.cashFlow(q(req.query)));
  });
  return r;
}
