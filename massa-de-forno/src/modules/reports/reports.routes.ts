import { Router } from "express";
import type { ReportsService } from "./reports.service.js";

export function reportsRoutes(service: ReportsService): Router {
  const r = Router();
  // GET /reports/summary?from=2026-12-01&to=2026-12-31  (padrão: hoje)
  r.get("/summary", (req, res) => {
    res.json(service.summary(req.query as Record<string, string>));
  });
  return r;
}
