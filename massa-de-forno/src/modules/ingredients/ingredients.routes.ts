import { Router } from "express";
import { z } from "zod";
import type { IngredientsService } from "./ingredients.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, EVERYONE, KITCHEN } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

export function ingredientsRoutes(service: IngredientsService): Router {
  const r = Router();
  // GET /ingredients?lowStock=true&includeInactive=true
  r.get("/", allow(EVERYONE), (req, res) => {
    res.json(
      service.list({
        lowStock: req.query.lowStock === "true",
        includeInactive: req.query.includeInactive === "true",
      }),
    );
  });
  // Lotes que vencem em até N dias (padrão 7), incluindo os já vencidos
  r.get("/batches/expiring", allow(KITCHEN), (req, res) => {
    const days = req.query.days === undefined ? 7 : z.coerce.number().int().nonnegative().parse(req.query.days);
    res.json(service.expiring(days));
  });
  r.post("/batches/:batchId/discard", allow(KITCHEN), (req, res) => {
    res.json(service.discardBatch(idParam.parse(req.params.batchId), req.body ?? {}));
  });
  r.get("/:id", allow(EVERYONE), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.post("/", allow(ADMIN), (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.patch("/:id", allow(ADMIN), (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  r.put("/:id/units", allow(ADMIN), (req, res) => {
    res.json(service.setUnits(idParam.parse(req.params.id), req.body));
  });
  // GET /ingredients/:id/batches?includeEmpty=true
  r.get("/:id/batches", allow(KITCHEN), (req, res) => {
    res.json(service.listBatches(idParam.parse(req.params.id), { includeEmpty: req.query.includeEmpty === "true" }));
  });
  r.get("/:id/movements", allow(KITCHEN), (req, res) => {
    res.json(service.listMovements(idParam.parse(req.params.id)));
  });
  // Cozinha também registra perdas e conferências de estoque
  r.post("/:id/movements", allow(KITCHEN), (req, res) => {
    res.status(201).json(service.addMovement(idParam.parse(req.params.id), req.body));
  });
  return r;
}
