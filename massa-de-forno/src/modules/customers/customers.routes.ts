import { Router } from "express";
import type { CustomersService } from "./customers.service.js";
import { idParam } from "../../shared/validation.js";
import { ADMIN, FLOOR } from "../../shared/auth.js";
import { allow, currentUser } from "../../http/auth.js";

/**
 * Cadastro de clientes. O que cada perfil vê é decidido no serviço (`viewer`): garçom e caixa
 * recebem só o contato de clientes ativos; dono/gerente, o cadastro inteiro e o histórico.
 */
export function customersRoutes(service: CustomersService): Router {
  const r = Router();
  r.use(allow(FLOOR));
  // GET /customers?q=ana  (busca por nome ou telefone)
  r.get("/", (req, res) => {
    res.json(
      service.list(
        {
          q: typeof req.query.q === "string" ? req.query.q : undefined,
          includeInactive: req.query.includeInactive === "true",
        },
        currentUser(req),
      ),
    );
  });
  r.get("/:id", (req, res) => {
    res.json(service.detail(idParam.parse(req.params.id), currentUser(req)));
  });
  r.post("/", (req, res) => {
    res.status(201).json(service.create(req.body, currentUser(req)));
  });
  r.patch("/:id", (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  // LGPD (direitos do titular): exportar e consentimentos, dono/gerente; anonimizar, só o dono.
  // Tudo entra na trilha de auditoria.
  r.get("/:id/export", allow(ADMIN), (req, res) => {
    const id = idParam.parse(req.params.id);
    res.setHeader("Content-Disposition", `attachment; filename="cliente-${id}.json"`);
    res.json(service.export(id, currentUser(req)));
  });
  // Anonimizar: só o dono, com { "reason": "pedido_do_titular" | "retencao" | "outro", "note"?: "..." }.
  r.post("/:id/anonymize", allow(["dono"]), (req, res) => {
    res.json(service.anonymize(idParam.parse(req.params.id), currentUser(req), req.body ?? {}));
  });
  r.put("/:id/consents", allow(ADMIN), (req, res) => {
    res.json(service.setConsents(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  return r;
}
