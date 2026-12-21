import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { ProductsService } from "../products/products.service.js";
import type { TablesService } from "../tables/tables.service.js";
import type { OrdersService } from "../orders/orders.service.js";

/**
 * Rotas abertas aos clientes, sem login. Só o cardápio e o pedido pelo QR code da mesa;
 * a mesa é identificada pelo código secreto do QR (nunca pelo número).
 */
export function publicRoutes(deps: { products: ProductsService; tables: TablesService; orders: OrdersService }): Router {
  const r = Router();
  // Código com formato errado (link cortado) é tratado como QR inválido: 404, como o desconhecido.
  const token = {
    parse(value: unknown): string {
      const r = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).safeParse(value);
      if (!r.success) throw new AppError("QR code inválido ou mesa fora de uso", 404);
      return r.data;
    },
  };

  r.get("/menu", (_req, res) => {
    res.json(deps.products.publicMenu());
  });
  // Mesa do QR code: só o número (para a tela "Mesa 3")
  r.get("/tables/:token", (req, res) => {
    const table = deps.tables.getByQrToken(token.parse(req.params.token));
    res.json({ number: table.number });
  });
  // Cliente faz o pedido: entra na conta da mesa e espera o garçom confirmar
  r.post("/tables/:token/orders", (req, res) => {
    const table = deps.tables.getByQrToken(token.parse(req.params.token));
    res.status(201).json(deps.orders.createFromCustomer(table.id, req.body ?? {}));
  });
  // Cliente acompanha os pedidos que fez: GET /public/tables/<código>/orders?ids=12,15
  r.get("/tables/:token/orders", (req, res) => {
    const table = deps.tables.getByQrToken(token.parse(req.params.token));
    const ids = String(req.query.ids ?? "")
      .split(",")
      .map(Number);
    res.json(deps.orders.customerOrders(table.id, ids));
  });
  return r;
}
