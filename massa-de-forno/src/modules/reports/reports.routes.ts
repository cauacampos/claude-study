import { Router } from "express";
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
  r.get("/period", (req, res) => {
    res.json(service.range(q(req.query)));
  });
  r.get("/summary", (req, res) => {
    res.json(service.summary(q(req.query)));
  });
  // Mais/menos vendidos e curva ABC
  r.get("/products", (req, res) => {
    res.json(service.products(q(req.query)));
  });
  r.get("/cmv", (req, res) => {
    res.json(service.cmv(q(req.query)));
  });
  r.get("/sales-by-time", (req, res) => {
    res.json(service.salesByTime(q(req.query)));
  });
  r.get("/waiters", (req, res) => {
    res.json(service.waiters(q(req.query)));
  });
  r.get("/prep-times", (req, res) => {
    res.json(service.prepTimes(q(req.query)));
  });
  r.get("/losses", (req, res) => {
    res.json(service.losses(q(req.query)));
  });
  // ?month=2027-01 (padrão: mês atual) ou ?from=&to=
  r.get("/dre", (req, res) => {
    res.json(service.dre(q(req.query)));
  });
  // ?days=30&openingBalanceCents=500000
  r.get("/cash-flow", (req, res) => {
    res.json(service.cashFlow(q(req.query)));
  });
  return r;
}
