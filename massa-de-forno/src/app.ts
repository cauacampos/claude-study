import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { ZodError } from "zod";
import type { Database } from "./db/connection.js";
import { createServices } from "./services.js";
import { AppError, TooManyRequestsError } from "./shared/errors.js";
import { ingredientsRoutes } from "./modules/ingredients/ingredients.routes.js";
import { productsRoutes } from "./modules/products/products.routes.js";
import { tablesRoutes } from "./modules/tables/tables.routes.js";
import { billsRoutes } from "./modules/bills/bills.routes.js";
import { ordersRoutes } from "./modules/orders/orders.routes.js";
import { kitchenRoutes } from "./modules/orders/kitchen.routes.js";
import { payablesRoutes } from "./modules/payables/payables.routes.js";
import { receivablesRoutes } from "./modules/receivables/receivables.routes.js";
import { reportsRoutes } from "./modules/reports/reports.routes.js";
import { authRoutes, usersRoutes } from "./modules/users/users.routes.js";
import { customersRoutes } from "./modules/customers/customers.routes.js";
import { suppliersRoutes } from "./modules/suppliers/suppliers.routes.js";
import { purchasesRoutes } from "./modules/purchases/purchases.routes.js";
import { paymentMethodsRoutes } from "./modules/payment-methods/payment-methods.routes.js";
import { cashRoutes } from "./modules/cash/cash.routes.js";
import { recurringPayablesRoutes } from "./modules/payables/recurring.routes.js";
import { loyaltyRoutes } from "./modules/loyalty/loyalty.routes.js";
import { publicRoutes } from "./modules/public/public.routes.js";
import { onlineRoutes } from "./modules/online/online.routes.js";
import { auditRoutes } from "./modules/audit/audit.routes.js";
import { privacyRoutes, settingsRoutes } from "./modules/privacy/privacy.routes.js";
import { requireAuth } from "./http/auth.js";
import { parseTrustProxy } from "./http/trust-proxy.js";

/**
 * Cria a aplicação HTTP. Recebe o banco por parâmetro para facilitar testes.
 * `trustProxy`: valor da variável TRUST_PROXY (padrão "loopback", ver http/trust-proxy.ts).
 * `cookieSecure`: COOKIE_SECURE=true marca o cookie da sessão como Secure (só https).
 */
export function createApp(db: Database, opts: { trustProxy?: string; cookieSecure?: boolean } = {}) {
  const services = createServices(db);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", parseTrustProxy(opts.trustProxy));
  // A API só devolve JSON/texto: nada de executar, embutir em frame ou vazar a URL (que
  // pode ter o código do QR da mesa) para outros sites.
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    next();
  });
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", app: "Massa de Forno" });
  });
  // Respostas com token ou dados internos/pessoais não ficam em cache (navegador ou proxy).
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  };
  app.use("/auth", noStore, authRoutes(services.users, { cookieSecure: opts.cookieSecure }));
  // Para os clientes, sem login: cardápio e pedido pelo QR code da mesa.
  app.use("/public", publicRoutes(services));

  // Daqui para baixo, tudo exige login (Authorization: Bearer <token> ou o cookie mdf_session
  // das telas, que exige X-Requested-With: massa-de-forno fora de GET/HEAD).
  app.use(requireAuth(services.users));
  app.use(noStore);
  app.use("/users", usersRoutes(services.users));
  app.use("/customers", customersRoutes(services.customers));
  app.use("/ingredients", ingredientsRoutes(services.ingredients));
  app.use("/suppliers", suppliersRoutes(services.suppliers));
  app.use("/purchases", purchasesRoutes(services.purchases));
  app.use("/products", productsRoutes(services.products));
  app.use("/tables", tablesRoutes(services.tables, services.bills));
  app.use("/orders", ordersRoutes(services.orders));
  app.use("/online", onlineRoutes(services.online));
  app.use("/kitchen", kitchenRoutes(services.orders));
  app.use("/bills", billsRoutes(services.bills));
  app.use("/recurring-payables", recurringPayablesRoutes(services.recurringPayables));
  app.use("/payment-methods", paymentMethodsRoutes(services.paymentMethods));
  app.use("/cash", cashRoutes(services.cash));
  app.use("/payables", payablesRoutes(services.payables));
  app.use("/receivables", receivablesRoutes(services.receivables));
  app.use("/loyalty", loyaltyRoutes(services.loyalty));
  app.use("/reports", reportsRoutes(services.reports));
  app.use("/audit", auditRoutes(services.audit));
  app.use("/privacy", privacyRoutes(services.privacy));
  app.use("/settings", settingsRoutes(services.privacy));

  app.use((_req, res) => {
    res.status(404).json({ error: "Rota não encontrada" });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: "Dados inválidos",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
      return;
    }
    if (err instanceof AppError) {
      if (err instanceof TooManyRequestsError && err.retryAfterSeconds) {
        res.setHeader("Retry-After", String(err.retryAfterSeconds));
      }
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "JSON inválido" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Erro interno" });
  };
  app.use(errorHandler);

  return { app, services };
}
