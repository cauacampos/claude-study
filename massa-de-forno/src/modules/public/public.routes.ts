import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { ProductsService } from "../products/products.service.js";
import type { TablesService } from "../tables/tables.service.js";
import type { OrdersService } from "../orders/orders.service.js";
import type { PrivacyService } from "../privacy/privacy.service.js";
import { RateLimiter, clientIp, rateLimit, tooMany } from "../../http/rate-limit.js";

/**
 * Códigos de mesa inválidos (404) por IP: segura quem tenta adivinhar códigos. Só conta o
 * 404 de código inválido ou de mesa fora de uso (`res.locals.invalidQrCode`); produto
 * inexistente num pedido com código válido não conta. Passou do limite, o IP leva 429 em
 * todo /public/tables até a janela acabar (senão ele saberia, pela diferença 404 x 429,
 * qual chute acertou).
 */
export const PUBLIC_INVALID_CODE_LIMIT = { limit: 30, windowMs: 60_000 };
/** Código válido: por código + IP (quem está na mesa consultando os pedidos). */
export const PUBLIC_TABLE_LIMIT = { limit: 120, windowMs: 60_000 };
/** Pedidos pelo QR por IP + código da mesa (o serviço ainda limita 3 esperando o garçom). */
export const PUBLIC_ORDER_LIMIT = { limit: 10, windowMs: 60_000 };
/** Cardápio: limite folgado, só contra abuso. */
export const PUBLIC_MENU_LIMIT = { limit: 300, windowMs: 60_000 };

const INVALID_QR = "QR code inválido ou mesa fora de uso";
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/**
 * Rotas abertas aos clientes, sem login. Só o cardápio e o pedido pelo QR code da mesa;
 * a mesa é identificada pelo código secreto do QR (nunca pelo número).
 */
export function publicRoutes(deps: {
  products: ProductsService;
  tables: TablesService;
  orders: OrdersService;
  privacy: PrivacyService;
}): Router {
  const r = Router();
  const wait = "Muitas requisições deste aparelho. Aguarde um minuto e tente de novo.";

  const menuLimit = rateLimit({
    ...PUBLIC_MENU_LIMIT,
    key: (req) => clientIp(req),
    message: "Muitas consultas ao cardápio. Aguarde um minuto e tente de novo.",
  });
  const invalidCodes = new RateLimiter(PUBLIC_INVALID_CODE_LIMIT);
  const perTable = new RateLimiter(PUBLIC_TABLE_LIMIT);
  // A chave usa o código já validado (formato e mesa existente): nada de chave enorme ou inventada.
  const orderLimit = rateLimit({
    ...PUBLIC_ORDER_LIMIT,
    key: (req) => `${clientIp(req)}|${(req.res!.locals.qrToken as string)}`,
    message: "Muitos pedidos seguidos. Aguarde um minuto ou chame o garçom.",
  });

  // Rotas da mesa: sem cache (código secreto e pedidos) e com o limite de códigos inválidos.
  r.use("/tables", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const ip = clientIp(req);
    const blocked = invalidCodes.peek(ip);
    if (blocked > 0) tooMany(wait, blocked);
    // Garante a vaga do IP no contador antes de responder: com o mapa lotado de IPs
    // bloqueados, o 404 deste IP não poderia ser contado, então ele leva 429 já.
    const noRoom = invalidCodes.hit(ip, 0);
    if (noRoom > 0) tooMany(wait, noRoom);
    res.on("finish", () => {
      // Só conta o 404 de código de mesa inválido (marcado abaixo), não o de produto
      // inexistente num pedido feito com código válido.
      if (res.statusCode === 404 && res.locals.invalidQrCode === true) invalidCodes.hit(ip);
    });
    next();
  });
  // Acha a mesa pelo código (formato errado = link cortado = 404, como o desconhecido) e
  // aplica o limite por código + IP.
  r.use("/tables/:token", (req, res, next) => {
    const parsed = tokenSchema.safeParse(req.params.token);
    if (!parsed.success) {
      res.locals.invalidQrCode = true;
      throw new AppError(INVALID_QR, 404);
    }
    let table;
    try {
      table = deps.tables.getByQrToken(parsed.data);
    } catch (err) {
      if (err instanceof AppError && err.status === 404) res.locals.invalidQrCode = true;
      throw err;
    }
    const w = perTable.hit(`${clientIp(req)}|${parsed.data}`);
    if (w > 0) tooMany(wait, w);
    res.locals.qrToken = parsed.data;
    res.locals.table = table;
    next();
  });

  r.get("/menu", menuLimit, (_req, res) => {
    res.json(deps.products.publicMenu());
  });
  // Aviso de privacidade: contato configurado pela gestão (ou null) e o prazo de retenção.
  r.get("/privacy", menuLimit, (_req, res) => {
    res.json(deps.privacy.publicInfo());
  });
  // Mesa do QR code: só o número (para a tela "Mesa 3")
  r.get("/tables/:token", (_req, res) => {
    res.json({ number: (res.locals.table as { number: number }).number });
  });
  // Cliente faz o pedido: entra na conta da mesa e espera o garçom confirmar
  r.post("/tables/:token/orders", orderLimit, (req, res) => {
    const table = res.locals.table as { id: number };
    res.status(201).json(deps.orders.createFromCustomer(table.id, req.body ?? {}));
  });
  // Cliente acompanha os pedidos que fez: GET /public/tables/<código>/orders?ids=12,15
  r.get("/tables/:token/orders", (req, res) => {
    const table = res.locals.table as { id: number };
    const ids = String(req.query.ids ?? "")
      .split(",")
      .map(Number);
    res.json(deps.orders.customerOrders(table.id, ids));
  });
  return r;
}
