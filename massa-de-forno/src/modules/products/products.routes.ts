import { Router } from "express";
import type { ProductsService } from "./products.service.js";
import { idParam } from "../../shared/validation.js";

export function productsRoutes(service: ProductsService): Router {
  const r = Router();
  // GET /products?category=massas&includeInactive=true
  r.get("/", (req, res) => {
    res.json(
      service.list({
        category: typeof req.query.category === "string" ? req.query.category : undefined,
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
  r.put("/:id/recipe", (req, res) => {
    res.json(service.setRecipe(idParam.parse(req.params.id), req.body));
  });
  return r;
}
