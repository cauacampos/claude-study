import { Router } from "express";
import type { BillsService } from "./bills.service.js";
import { idParam } from "../../shared/validation.js";

export function billsRoutes(service: BillsService): Router {
  const r = Router();
  // GET /bills?status=aberta&tableId=1&date=2026-12-21
  r.get("/", (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.patch("/:id", (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  // Paga a conta inteira e libera a mesa
  r.post("/:id/close", (req, res) => {
    res.json(service.close(idParam.parse(req.params.id), req.body));
  });
  return r;
}
