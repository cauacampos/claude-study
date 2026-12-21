import { Router } from "express";
import type { IngredientsService } from "./ingredients.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, EVERYONE, KITCHEN } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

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
  r.get("/:id", allow(EVERYONE), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.post("/", allow(ADMIN), (req, res) => {
    res.status(201).json(service.create(req.body));
  });
  r.patch("/:id", allow(ADMIN), (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body));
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
