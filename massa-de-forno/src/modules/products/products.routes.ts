import { Router } from "express";
import type { ProductsService } from "./products.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, EVERYONE } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

export function productsRoutes(service: ProductsService): Router {
  const r = Router();
  // GET /products?category=massas&includeInactive=true
  r.get("/", allow(EVERYONE), (req, res) => {
    res.json(
      service.list({
        category: typeof req.query.category === "string" ? req.query.category : undefined,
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
    res.json(service.update(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  r.put("/:id/recipe", allow(ADMIN), (req, res) => {
    res.json(service.setRecipe(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  // Substitui os grupos de escolha de um combo
  r.put("/:id/combo", allow(ADMIN), (req, res) => {
    res.json(service.setComboGroups(idParam.parse(req.params.id), req.body));
  });
  return r;
}
