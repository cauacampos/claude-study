import { Router } from "express";
import { ADMIN } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";
import type { PayablesService } from "./payables.service.js";
import { idParam } from "../../shared/validation.js";

export function payablesRoutes(service: PayablesService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  // GET /payables?status=vencida&category=fornecedor&from=2026-12-01&to=2026-12-31
  r.get("/", (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.post("/", (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.patch("/:id", (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  r.post("/:id/pay", (req, res) => {
    res.json(service.pay(idParam.parse(req.params.id), req.body ?? {}, currentUser(req)));
  });
  // Cancelar: { "reason": "..." } (até 200 caracteres); fica quem/quando/por quê e entra na trilha.
  r.post("/:id/cancel", (req, res) => {
    res.json(service.cancel(idParam.parse(req.params.id), req.body ?? {}, currentUser(req)));
  });
  return r;
}
