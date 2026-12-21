import { Router } from "express";
import type { SuppliersService } from "./suppliers.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, KITCHEN } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

export function suppliersRoutes(service: SuppliersService): Router {
  const r = Router();
  // GET /suppliers?q=laticínios&includeInactive=true
  r.get("/", allow(KITCHEN), (req, res) => {
    res.json(
      service.list({
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        includeInactive: req.query.includeInactive === "true",
      }),
    );
  });
  r.get("/:id", allow(KITCHEN), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.get("/:id/prices", allow(ADMIN), (req, res) => {
    res.json(service.prices(idParam.parse(req.params.id)));
  });
  r.post("/", allow(ADMIN), (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.patch("/:id", allow(ADMIN), (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  return r;
}
