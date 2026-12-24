import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { ProductsService } from "../products/products.service.js";
import type { TablesService } from "../tables/tables.service.js";
import type { OrdersService } from "../orders/orders.service.js";
import type { PrivacyService } from "../privacy/privacy.service.js";
import { CouponError, type OnlineOrdersService } from "../online/online.service.js";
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
/** Pedido online (delivery/retirada) por IP: poucos por janela (o serviço ainda limita os que esperam). */
export const PUBLIC_ONLINE_ORDER_LIMIT = { limit: 5, windowMs: 10 * 60_000 };
/** Orçamento do carrinho (taxa, cupom, total) por IP. */
export const PUBLIC_QUOTE_LIMIT = { limit: 60, windowMs: 60_000 };
/** Cupons inválidos por IP: segura quem tenta adivinhar códigos (passou, 429 até a janela acabar). */
export const PUBLIC_COUPON_FAIL_LIMIT = { limit: 10, windowMs: 10 * 60_000 };
/** Códigos de acompanhamento inválidos por IP. */
export const PUBLIC_TRACK_FAIL_LIMIT = { limit: 30, windowMs: 60_000 };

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
  online: OnlineOrdersService;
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

  // --- Pedido online pelo cardápio (delivery/retirada), sem conta nem cadastro ---------------
  const couponFails = new RateLimiter(PUBLIC_COUPON_FAIL_LIMIT);
  const trackFails = new RateLimiter(PUBLIC_TRACK_FAIL_LIMIT);
  const quoteLimit = rateLimit({
    ...PUBLIC_QUOTE_LIMIT,
    key: (req) => clientIp(req),
    message: wait,
  });
  const onlineOrderLimit = rateLimit({
    ...PUBLIC_ONLINE_ORDER_LIMIT,
    key: (req) => clientIp(req),
    message: "Muitos pedidos seguidos deste aparelho. Aguarde alguns minutos ou ligue para a loja.",
  });
  /** Bloqueado por cupons errados? Erro de cupom conta mais um. */
  const withCoupon = <T>(req: import("express").Request, fn: () => T): T => {
    const ip = clientIp(req);
    const hasCoupon = typeof req.body?.couponCode === "string" && req.body.couponCode.trim() !== "";
    if (hasCoupon) {
      const blocked = couponFails.peek(ip);
      if (blocked > 0) tooMany("Muitos cupons inválidos. Aguarde alguns minutos e tente de novo.", blocked);
    }
    try {
      return fn();
    } catch (err) {
      if (err instanceof CouponError) couponFails.hit(ip);
      throw err;
    }
  };
  r.use("/online", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  r.get("/online", menuLimit, (_req, res) => {
    res.json(deps.online.publicInfo());
  });
  r.post("/online/quote", quoteLimit, (req, res) => {
    res.json(withCoupon(req, () => deps.online.quote(req.body ?? {})));
  });
  r.post("/online/orders", onlineOrderLimit, (req, res) => {
    res.status(201).json(withCoupon(req, () => deps.online.create(req.body ?? {})));
  });
  // Acompanhar: GET /public/online/orders/<código secreto>
  r.get("/online/orders/:code", (req, res) => {
    const ip = clientIp(req);
    const blocked = trackFails.peek(ip);
    if (blocked > 0) tooMany(wait, blocked);
    const parsed = tokenSchema.safeParse(req.params.code);
    try {
      if (!parsed.success) throw new AppError("Pedido não encontrado", 404);
      res.json(deps.online.track(parsed.data));
    } catch (err) {
      if (err instanceof AppError && err.status === 404) trackFails.hit(ip);
      throw err;
    }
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
