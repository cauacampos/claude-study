import { Router } from "express";
import { z } from "zod";
import { TABLE_STATUSES, type TablesService } from "./tables.service.js";
import type { BillsService } from "../bills/bills.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, EVERYONE, FLOOR } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

export function tablesRoutes(service: TablesService, bills: BillsService): Router {
  const r = Router();
  // GET /tables?status=livre
  r.get("/", allow(EVERYONE), (req, res) => {
    const status = z.enum(TABLE_STATUSES).optional().parse(req.query.status);
    res.json(service.list({ status }));
  });
  // QR codes das mesas (o código permite pedir na mesa): só dono/gerente
  r.get("/qr-codes", allow(ADMIN), (_req, res) => {
    res.json(service.listQrCodes());
  });
  r.post("/:id/qr-code", allow(ADMIN), (req, res) => {
    res.json(service.regenerateQrCode(idParam.parse(req.params.id), currentUser(req)));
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
  // Reservar/liberar/inativar: salão
  r.post("/:id/status", allow(FLOOR), (req, res) => {
    res.json(service.setStatus(idParam.parse(req.params.id), req.body));
  });
  // Clientes sentaram: abre a conta da mesa (o primeiro pedido também abre sozinho)
  r.post("/:id/open", allow(FLOOR), (req, res) => {
    const user = currentUser(req);
    res.status(201).json(bills.open(idParam.parse(req.params.id), req.body ?? {}, user.id, user));
  });
  // Conta aberta da mesa, com todos os pedidos e o total
  r.get("/:id/bill", allow(FLOOR), (req, res) => {
    res.json(bills.getOpenByTable(idParam.parse(req.params.id)));
  });
  return r;
}
