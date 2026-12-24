import { Router } from "express";
import { ADMIN, FLOOR } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";
import { idParam } from "../../shared/validation.js";
import type { OnlineOrdersService } from "./online.service.js";

/** Gestão do pedido online: configuração (taxa, mínimo, pausar) e cupons. */
export function onlineRoutes(service: OnlineOrdersService): Router {
  const r = Router();
  r.get("/settings", allow(FLOOR), (_req, res) => {
    res.json(service.settings());
  });
  r.put("/settings", allow(ADMIN), (req, res) => {
    res.json(service.updateSettings(req.body ?? {}, currentUser(req)));
  });
  r.get("/coupons", allow(ADMIN), (_req, res) => {
    res.json(service.listCoupons());
  });
  r.post("/coupons", allow(ADMIN), (req, res) => {
    res.status(201).json(service.saveCoupon(null, req.body ?? {}, currentUser(req)));
  });
  r.put("/coupons/:id", allow(ADMIN), (req, res) => {
    res.json(service.saveCoupon(idParam.parse(req.params.id), req.body ?? {}, currentUser(req)));
  });
  return r;
}
