import { Router } from "express";
import type { OrdersService } from "./orders.service.js";
import { EVERYONE } from "../../shared/auth.js";
import { allow } from "../../http/auth.js";

/** Tela da cozinha (KDS): fila de itens a preparar. */
export function kitchenRoutes(service: OrdersService): Router {
  const r = Router();
  // GET /kitchen/queue?sector=cozinha&includeReady=false
  r.get("/queue", allow(EVERYONE), (req, res) => {
    res.json(service.kitchenQueue(req.query as Record<string, string>));
  });
  return r;
}
