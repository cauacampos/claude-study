import { Router } from "express";
import type { BillsService } from "./bills.service.js";
import { idParam } from "../../shared/validation.js";
import { CASHIER, FLOOR } from "../../shared/auth.js";
import { allow, assertCanDiscount } from "../../http/auth.js";

export function billsRoutes(service: BillsService): Router {
  const r = Router();
  // GET /bills?status=aberta&tableId=1&date=2026-12-21
  r.get("/", allow(FLOOR), (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", allow(FLOOR), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.patch("/:id", allow(FLOOR), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  // Paga a conta inteira e libera a mesa
  r.post("/:id/close", allow(CASHIER), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.close(idParam.parse(req.params.id), req.body));
  });
  return r;
}
