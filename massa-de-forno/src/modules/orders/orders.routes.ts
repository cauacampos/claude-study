import { Router } from "express";
import type { OrdersService } from "./orders.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, CASHIER, EVERYONE, FLOOR } from "../../shared/auth.js";
import { allow, assertCanDiscount, currentUser } from "../../http/auth.js";

export function ordersRoutes(service: OrdersService): Router {
  const r = Router();
  // GET /orders?status=ativos&type=delivery&date=2026-12-21
  r.get("/", allow(EVERYONE), (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", allow(EVERYONE), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.post("/", allow(FLOOR), (req, res) => {
    res.status(201).json(service.create(req.body, currentUser(req).id));
  });
  r.patch("/:id", allow(FLOOR), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  r.post("/:id/items", allow(FLOOR), (req, res) => {
    res.status(201).json(service.addItem(idParam.parse(req.params.id), req.body));
  });
  r.delete("/:id/items/:itemId", allow(FLOOR), (req, res) => {
    res.json(service.removeItem(idParam.parse(req.params.id), idParam.parse(req.params.itemId)));
  });
  // Cozinha e salão avançam o preparo
  r.post("/:id/advance", allow(EVERYONE), (req, res) => {
    res.json(service.advance(idParam.parse(req.params.id)));
  });
  r.post("/:id/close", allow(CASHIER), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.close(idParam.parse(req.params.id), req.body));
  });
  r.post("/:id/cancel", allow(ADMIN), (req, res) => {
    res.json(service.cancel(idParam.parse(req.params.id), req.body));
  });
  return r;
}
