import { Router } from "express";
import type { PaymentMethodsService } from "./payment-methods.service.js";
import { ADMIN, CASHIER } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

export function paymentMethodsRoutes(service: PaymentMethodsService): Router {
  const r = Router();
  // GET /payment-methods?includeInactive=true
  r.get("/", allow(CASHIER), (req, res) => {
    res.json(service.list({ includeInactive: req.query.includeInactive === "true" }));
  });
  r.get("/:code", allow(CASHIER), (req, res) => {
    res.json(service.get(String(req.params.code)));
  });
  r.post("/", allow(ADMIN), (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.patch("/:code", allow(ADMIN), (req, res) => {
    res.json(service.update(String(req.params.code), req.body, currentUser(req)));
  });
  return r;
}
