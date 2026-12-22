import { Router } from "express";
import type { PrivacyService } from "./privacy.service.js";
import { ADMIN } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

/**
 * POST /privacy/retention/run { "force"?: true } (dono/gerente): roda a retenção agora. Se a
 * trava segurar, volta 200 com `blocked` (o aviso) e nada feito; `force: true` roda assim mesmo.
 */
export function privacyRoutes(service: PrivacyService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  r.post("/retention/run", (req, res) => {
    res.json(service.runRetention(currentUser(req), req.body ?? {}));
  });
  return r;
}

/** PUT /settings/privacy-contact { "contact": "..." | null } (dono/gerente). */
export function settingsRoutes(service: PrivacyService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  r.put("/privacy-contact", (req, res) => {
    res.json(service.setContact(req.body, currentUser(req)));
  });
  return r;
}
