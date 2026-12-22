import { Router } from "express";
import type { AuditService } from "./audit.service.js";
import { ADMIN } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

/** GET /audit?from=2026-12-01&to=2026-12-22&action=pedido.cancelar&userId=2&page=1&pageSize=50 (dono/gerente). */
export function auditRoutes(service: AuditService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  r.get("/", (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  return r;
}
