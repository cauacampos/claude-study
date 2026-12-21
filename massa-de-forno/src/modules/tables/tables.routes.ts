import { Router } from "express";
import { z } from "zod";
import { TABLE_STATUSES, type TablesService } from "./tables.service.js";
import type { BillsService } from "../bills/bills.service.js";
import { idParam } from "../../shared/validation.js";

export function tablesRoutes(service: TablesService, bills: BillsService): Router {
  const r = Router();
  // GET /tables?status=livre
  r.get("/", (req, res) => {
    const status = z.enum(TABLE_STATUSES).optional().parse(req.query.status);
    res.json(service.list({ status }));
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
  r.post("/:id/status", (req, res) => {
    res.json(service.setStatus(idParam.parse(req.params.id), req.body));
  });
  // Clientes sentaram: abre a conta da mesa (o primeiro pedido também abre sozinho)
  r.post("/:id/open", (req, res) => {
    res.status(201).json(bills.open(idParam.parse(req.params.id), req.body ?? {}));
  });
  // Conta aberta da mesa, com todos os pedidos e o total
  r.get("/:id/bill", (req, res) => {
    res.json(bills.getOpenByTable(idParam.parse(req.params.id)));
  });
  return r;
}
