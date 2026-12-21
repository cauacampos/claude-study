import { Router } from "express";
import type { OrdersService } from "./orders.service.js";
import { idParam } from "../../shared/validation.js";

export function ordersRoutes(service: OrdersService): Router {
  const r = Router();
  // GET /orders?status=ativos&type=delivery&date=2026-12-21
  r.get("/", (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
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
  r.post("/:id/items", (req, res) => {
    res.status(201).json(service.addItem(idParam.parse(req.params.id), req.body));
  });
  r.delete("/:id/items/:itemId", (req, res) => {
    res.json(service.removeItem(idParam.parse(req.params.id), idParam.parse(req.params.itemId)));
  });
  r.post("/:id/advance", (req, res) => {
    res.json(service.advance(idParam.parse(req.params.id)));
  });
  r.post("/:id/close", (req, res) => {
    res.json(service.close(idParam.parse(req.params.id), req.body));
  });
  r.post("/:id/cancel", (req, res) => {
    res.json(service.cancel(idParam.parse(req.params.id), req.body));
  });
  return r;
}
