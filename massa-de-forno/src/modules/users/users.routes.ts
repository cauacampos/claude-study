import { Router } from "express";
import type { UsersService } from "./users.service.js";
import { ADMIN } from "../../shared/auth.js";
import { allow, currentUser, requireAuth } from "../../http/auth.js";
import { idParam } from "../../shared/validation.js";
import { clientIp } from "../../http/rate-limit.js";

/** Rotas públicas de login + rotas do usuário logado. */
export function authRoutes(service: UsersService): Router {
  const r = Router();
  // Primeiro acesso: diz se ainda dá para criar o dono (a tela de login usa isso)
  r.get("/setup", (_req, res) => {
    res.json({ available: !service.hasAnyUser() });
  });
  // Primeiro acesso: cria o dono (só funciona enquanto não existe nenhum usuário)
  r.post("/setup", (req, res) => {
    res.status(201).json(service.setup(req.body));
  });
  r.post("/login", (req, res) => {
    res.json(service.login(req.body, clientIp(req)));
  });
  r.post("/logout", requireAuth(service), (req, res) => {
    service.logout(req.token!);
    res.status(204).end();
  });
  r.get("/me", requireAuth(service), (req, res) => {
    res.json(service.get(currentUser(req).id));
  });
  r.post("/me/password", requireAuth(service), (req, res) => {
    service.changeOwnPassword(currentUser(req), req.body, req.token);
    res.status(204).end();
  });
  return r;
}

/** Cadastro de usuários (dono e gerente). */
export function usersRoutes(service: UsersService): Router {
  const r = Router();
  r.use(allow(ADMIN));
  r.get("/", (_req, res) => {
    res.json(service.list());
  });
  // Redes com o login bloqueado (muitas tentativas do mesmo lugar) e liberação pela gestão.
  // Antes de "/:id", senão "blocked-networks" seria lido como id.
  r.get("/blocked-networks", (req, res) => {
    res.json(service.listBlockedNetworks(clientIp(req)));
  });
  r.post("/blocked-networks/unblock", (req, res) => {
    service.unblockNetwork(req.body, currentUser(req));
    res.status(204).end();
  });
  r.get("/:id", (req, res) => {
    res.json(service.get(idParam.parse(req.params.id)));
  });
  r.post("/", (req, res) => {
    res.status(201).json(service.create(req.body, currentUser(req)));
  });
  r.patch("/:id", (req, res) => {
    res.json(service.update(idParam.parse(req.params.id), req.body, currentUser(req)));
  });
  // Limpa os bloqueios de login do usuário (errou a senha demais, ou alguém errou por ele)
  r.post("/:id/unlock", (req, res) => {
    service.unlock(idParam.parse(req.params.id), currentUser(req));
    res.status(204).end();
  });
  return r;
}
