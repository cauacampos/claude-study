import { Router } from "express";
import { z } from "zod";
import type { OrdersService } from "./orders.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, CASHIER, EVERYONE, FLOOR, KITCHEN } from "../../shared/auth.js";
import { allow, assertCanDiscount, currentUser } from "../../http/auth.js";

/** `from`: status que a tela viu; se o item já mudou, 409 (não pula etapa). */
const advanceItemSchema = z.object({ from: z.enum(["na_fila", "em_preparo", "pronto"]).optional() });

export function ordersRoutes(service: OrdersService): Router {
  const r = Router();
  // Toda rota /:id: garçom, caixa e cozinha só alcançam pedido ativo, de hoje ou de conta de
  // mesa do dia (ver OrdersService.assertVisible); senão 404, como no GET /orders/:id. Roda
  // antes do allow() da rota: para quem não tem permissão, 403/404 revela só se o pedido é do dia.
  r.param("id", (req, _res, next, value) => {
    try {
      service.assertVisible(idParam.parse(value), currentUser(req).role);
      next();
    } catch (err) {
      next(err);
    }
  });
  // GET /orders?status=ativos&type=delivery&date=2026-12-21
  // Quem não é gestão recebe só os pedidos ativos ou de hoje (ver OrdersService.list).
  r.get("/", allow(EVERYONE), (req, res) => {
    const role = currentUser(req).role;
    res.json(service.list(req.query as Record<string, string>, role).map((o) => service.viewFor(role, o)));
  });
  // Garçom, caixa e cozinha: só pedido ativo, de hoje ou de conta de mesa do dia (senão 404).
  r.get("/:id", allow(EVERYONE), (req, res) => {
    const role = currentUser(req).role;
    const order = service.viewFor(role, service.get(idParam.parse(req.params.id), role));
    // Pagamentos (forma e valor) para quem atende/cobra; a cozinha não precisa.
    res.json(role === "cozinha" ? order : { ...order, payments: service.payments(order.id) });
  });
  // Garçom/caixa: customerId de cliente inativo dá 404 (ver CustomersService.get).
  r.post("/", allow(FLOOR), (req, res) => {
    const user = currentUser(req);
    res.status(201).json(service.create(req.body, user.id, "equipe", user));
  });
  r.patch("/:id", allow(FLOOR), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.update(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  r.post("/:id/items", allow(FLOOR), (req, res) => {
    res.status(201).json(service.addItem(idParam.parse(req.params.id), req.body, currentUser(req).id));
  });
  r.delete("/:id/items/:itemId", allow(FLOOR), (req, res) => {
    res.json(service.removeItem(idParam.parse(req.params.id), idParam.parse(req.params.itemId), currentUser(req).id));
  });
  // Cancela item já enviado (não cobra; insumo usado não volta): só gerência
  r.post("/:id/items/:itemId/cancel", allow(ADMIN), (req, res) => {
    res.json(
      service.cancelItem(idParam.parse(req.params.id), idParam.parse(req.params.itemId), req.body, currentUser(req).id),
    );
  });
  // Cozinha avança um item: na_fila -> em_preparo -> pronto -> entregue
  r.post("/:id/items/:itemId/advance", allow(EVERYONE), (req, res) => {
    const { from } = advanceItemSchema.parse(req.body ?? {});
    const order = service.advanceItem(idParam.parse(req.params.id), idParam.parse(req.params.itemId), from);
    res.json(service.viewFor(currentUser(req).role, order));
  });
  // Envia os itens pendentes para a cozinha e devolve as comandas por setor
  r.post("/:id/send", allow(FLOOR), (req, res) => {
    res.json(service.send(idParam.parse(req.params.id)));
  });
  // Pedido do QR code que o garçom não vai enviar (brincadeira, mesa errada): { "reason": "..." }
  r.post("/:id/reject", allow(FLOOR), (req, res) => {
    res.json(service.rejectCustomerOrder(idParam.parse(req.params.id), req.body, currentUser(req).id));
  });
  // Garçom serve o que está pronto
  // Resgate de prêmio de fidelidade: { "rewardId": 3 }
  r.post("/:id/redeem", allow(FLOOR), (req, res) => {
    const { rewardId } = z.object({ rewardId: z.number().int().positive() }).parse(req.body);
    res.json(service.redeemReward(idParam.parse(req.params.id), rewardId, currentUser(req).id));
  });
  r.post("/:id/deliver", allow(FLOOR), (req, res) => {
    res.json(service.deliver(idParam.parse(req.params.id)));
  });
  // Atalho: avança o pedido inteiro um passo (envia pendentes ou avança todos os itens)
  r.post("/:id/advance", allow(EVERYONE), (req, res) => {
    res.json(service.viewFor(currentUser(req).role, service.advance(idParam.parse(req.params.id))));
  });
  // Comandas para impressão. ?batch=2 escolhe o envio (padrão: o último);
  // ?format=text devolve texto puro, pronto para a impressora.
  r.get("/:id/tickets", allow([...FLOOR, ...KITCHEN]), (req, res) => {
    const batch = z.coerce.number().int().positive().optional().parse(req.query.batch);
    const tickets = service.tickets(idParam.parse(req.params.id), batch);
    if (req.query.format === "text") {
      res.type("text/plain").send(tickets.map((t) => t.text).join("\n"));
      return;
    }
    res.json(tickets);
  });
  r.post("/:id/close", allow(CASHIER), (req, res) => {
    assertCanDiscount(req, req.body);
    res.json(service.close(idParam.parse(req.params.id), req.body, currentUser(req).id));
  });
  r.post("/:id/cancel", allow(ADMIN), (req, res) => {
    res.json(service.cancel(idParam.parse(req.params.id), req.body, currentUser(req).id));
  });
  return r;
}
