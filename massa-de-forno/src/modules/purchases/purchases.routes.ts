import { Router } from "express";
import type { PurchasesService } from "./purchases.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, KITCHEN, isAdmin } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

export function purchasesRoutes(service: PurchasesService): Router {
  const r = Router();
  // Lista de compras automática (antes de "/:id")
  r.get("/shopping-list", allow(KITCHEN), (_req, res) => {
    res.json(service.shoppingList());
  });
  // Gera pedidos de compra em rascunho, um por fornecedor
  r.post("/shopping-list/generate", allow(ADMIN), (req, res) => {
    res.status(201).json(service.generateFromShoppingList(currentUser(req).id));
  });
  // GET /purchases?status=enviado&supplierId=1
  r.get("/", allow(KITCHEN), (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", allow(KITCHEN), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  // Texto para mandar ao fornecedor
  r.get("/:id/message", allow(ADMIN), (req, res) => {
    res.type("text/plain").send(service.message(idParam.parse(req.params.id)));
  });
  r.post("/", allow(ADMIN), (req, res) => {
    res.status(201).json(service.create(req.body, currentUser(req).id));
  });
  r.patch("/:id", allow(ADMIN), (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  r.post("/:id/send", allow(ADMIN), (req, res) => {
    res.json(service.send(idParam.parse(req.params.id)));
  });
  // Quem recebe a mercadoria costuma ser a cozinha (sem mudar preço nem vencimento)
  r.post("/:id/receive", allow(KITCHEN), (req, res) => {
    const canChangePrices = isAdmin(currentUser(req));
    res.json(service.receive(idParam.parse(req.params.id), req.body ?? {}, { canChangePrices }));
  });
  r.post("/:id/cancel", allow(ADMIN), (req, res) => {
    res.json(service.cancel(idParam.parse(req.params.id), req.body));
  });
  return r;
}
