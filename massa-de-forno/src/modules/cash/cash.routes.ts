import { Router } from "express";
import type { CashService } from "./cash.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, CASHIER } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

export function cashRoutes(service: CashService): Router {
  const r = Router();
  r.use(allow(CASHIER));
  // Caixa aberto agora (null se fechado)
  r.get("/current", (_req, res) => {
    res.json(service.current());
  });
  r.post("/open", (req, res) => {
    res.status(201).json(service.open(req.body, currentUser(req).id));
  });
  r.post("/withdrawals", (req, res) => {
    res.status(201).json(service.withdraw(req.body, currentUser(req).id));
  });
  r.post("/deposits", (req, res) => {
    res.status(201).json(service.deposit(req.body, currentUser(req).id));
  });
  r.post("/close", (req, res) => {
    res.json(service.close(req.body, currentUser(req).id));
  });
  // Histórico de caixas: só dono/gerente
  r.get("/sessions", allow(ADMIN), (_req, res) => {
    res.json(service.list());
  });
  r.get("/sessions/:id", allow(ADMIN), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  return r;
}
