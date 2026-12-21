import { Router } from "express";
import type { LoyaltyService } from "./loyalty.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, FLOOR } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

export function loyaltyRoutes(service: LoyaltyService): Router {
  const r = Router();
  r.get("/settings", allow(FLOOR), (_req, res) => {
    res.json(service.settings());
  });
  r.put("/settings", allow(ADMIN), (req, res) => {
    res.json(service.updateSettings(req.body));
  });
  // Cartão do cliente: carimbos e prêmios disponíveis
  r.get("/customers/:id", allow(FLOOR), (req, res) => {
    res.json(service.card(idParam.parse(req.params.id)));
  });
  r.get("/customers/:id/rewards", allow(FLOOR), (req, res) => {
    res.json(service.rewards(idParam.parse(req.params.id)));
  });
  return r;
}
