import { Router } from "express";
import type { CustomersService } from "./customers.service.js";
import { idParam } from "../../shared/validation.js";
import { FLOOR } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

export function customersRoutes(service: CustomersService): Router {
  const r = Router();
  r.use(allow(FLOOR));
  // GET /customers?q=ana  (busca por nome ou telefone)
  r.get("/", (req, res) => {
    res.json(
      service.list({
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        includeInactive: req.query.includeInactive === "true",
      }),
    );
  });
  r.get("/:id", (req, res) => {
    const id = idParam.parse(req.params.id);
    res.json({ ...service.get(id), history: service.history(id) });
  });
  r.post("/", (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.patch("/:id", (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  return r;
}
