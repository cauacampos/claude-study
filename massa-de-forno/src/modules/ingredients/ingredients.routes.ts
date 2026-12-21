import { Router } from "express";
import type { IngredientsService } from "./ingredients.service.js";
import { idParam } from "../../shared/validation.js";

export function ingredientsRoutes(service: IngredientsService): Router {
  const r = Router();
  // GET /ingredients?lowStock=true&includeInactive=true
  r.get("/", (req, res) => {
    res.json(
      service.list({
        lowStock: req.query.lowStock === "true",
        includeInactive: req.query.includeInactive === "true",
      }),
    );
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
  r.get("/:id/movements", (req, res) => {
    res.json(service.listMovements(idParam.parse(req.params.id)));
  });
  r.post("/:id/movements", (req, res) => {
    res.status(201).json(service.addMovement(idParam.parse(req.params.id), req.body));
  });
  return r;
}
