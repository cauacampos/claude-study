import { Router } from "express";
import { ADMIN, CASHIER } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";
import type { ReceivablesService } from "./receivables.service.js";
import { idParam } from "../../shared/validation.js";

export function receivablesRoutes(service: ReceivablesService): Router {
  const r = Router();
  r.use(allow(CASHIER));
  // GET /receivables?status=pendente&from=2026-12-01&to=2026-12-31
  r.get("/", (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.post("/", (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.post("/:id/receive", (req, res) => {
    res.json(service.receive(idParam.parse(req.params.id), req.body ?? {}));
  });
  // Cancelar: só dono/gerente, com { "reason": "..." } (até 200 caracteres); entra na trilha.
  r.post("/:id/cancel", allow(ADMIN), (req, res) => {
    res.json(service.cancel(idParam.parse(req.params.id), req.body ?? {}, currentUser(req)));
  });
  return r;
}
