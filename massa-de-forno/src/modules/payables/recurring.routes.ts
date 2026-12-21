import { Router } from "express";
import type { RecurringPayablesService } from "./recurring.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

export function recurringPayablesRoutes(service: RecurringPayablesService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  r.get("/", (req, res) => {
    res.json(service.list({ includeInactive: req.query.includeInactive === "true" }));
  });
  // Gera as contas a pagar do mês (ou dos próximos N meses). Pode rodar várias vezes.
  r.post("/generate", (req, res) => {
    res.status(201).json(service.generate(req.body ?? {}));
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
  return r;
}
