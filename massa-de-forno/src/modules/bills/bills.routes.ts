import { Router } from "express";
import { z } from "zod";
import type { BillsService } from "./bills.service.js";
import { idParam } from "../../shared/validation.js";
import { CASHIER, FLOOR } from "../../shared/auth.js";
import { allow, assertCanDiscount, currentUser } from "../../http/auth.js";

export function billsRoutes(service: BillsService): Router {
  const r = Router();
  // GET /bills?status=aberta&tableId=1&date=2026-12-21
  r.get("/", allow(FLOOR), (req, res) => {
    res.json(service.list(req.query as Record<string, string>));
  });
  r.get("/:id", allow(FLOOR), (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.patch("/:id", allow(FLOOR), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.update(idParam.parse(req.params.id), req.body));
  });
  // Comandas individuais
  r.post("/:id/tabs", allow(FLOOR), (req, res) => {
    res.status(201).json(service.addTab(idParam.parse(req.params.id), req.body));
  });
  // Pagamento parcial (da conta ou de uma comanda), sem fechar a mesa
  r.post("/:id/pay", allow(CASHIER), (req, res) => {
    res.json(service.pay(idParam.parse(req.params.id), req.body));
  });
  // Quanto cada um paga dividindo igualmente: GET /bills/1/split?people=3
  r.get("/:id/split", allow(FLOOR), (req, res) => {
    const people = z.coerce.number().int().parse(req.query.people);
    res.json(service.split(idParam.parse(req.params.id), people));
  });
  // Pré-conta para o cliente conferir (texto). ?tabId=2 = só uma comanda
  r.get("/:id/receipt", allow(FLOOR), (req, res) => {
    const tabId = z.coerce.number().int().positive().optional().parse(req.query.tabId);
    res.type("text/plain").send(service.receipt(idParam.parse(req.params.id), tabId));
  });
  // Paga o que falta e libera a(s) mesa(s)
  r.post("/:id/close", allow(CASHIER), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.close(idParam.parse(req.params.id), req.body));
  });
  // Juntar mesa (livre ou com conta, que é unida a esta)
  r.post("/:id/tables", allow(FLOOR), (req, res) => {
    res.json(service.joinTable(idParam.parse(req.params.id), req.body));
  });
  // Separar mesa juntada
  r.delete("/:id/tables/:tableId", allow(FLOOR), (req, res) => {
    res.json(service.detachTable(idParam.parse(req.params.id), idParam.parse(req.params.tableId)));
  });
  // Trocar a conta de mesa
  r.post("/:id/transfer", allow(FLOOR), (req, res) => {
    res.json(service.transfer(idParam.parse(req.params.id), req.body));
  });
  // Dividir a mesa: mover pedidos para outra mesa
  r.post("/:id/move-orders", allow(FLOOR), (req, res) => {
    res.json(service.moveOrders(idParam.parse(req.params.id), req.body, currentUser(req).id));
  });
  return r;
}
