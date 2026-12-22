import { Router } from "express";
import type { UsersService } from "./users.service.js";
import { ADMIN } from "../../shared/auth.js";
import {
  allow,
  assertCsrf,
  assertLoginCsrf,
  clearSessionCookie,
  currentUser,
  hasCsrfHeader,
  readToken,
  requireAuth,
  setSessionCookie,
} from "../../http/auth.js";
import { idParam } from "../../shared/validation.js";
import { clientIp } from "../../http/rate-limit.js";

/**
 * Rotas públicas de login + rotas do usuário logado. Login e setup gravam o token no cookie
 * `mdf_session` (HttpOnly), que é o que as telas usam. Vindos de navegador, exigem
 * `X-Requested-With: massa-de-forno` (anti-CSRF, ver `assertLoginCsrf`). O login só devolve o
 * `token` no corpo para clientes da API (sem esse cabeçalho): a tela manda o cabeçalho e não
 * recebe o token, que fica só no cookie. `cookieSecure`: COOKIE_SECURE=true (produção com https).
 */
export function authRoutes(service: UsersService, opts: { cookieSecure?: boolean } = {}): Router {
  const r = Router();
  const secure = opts.cookieSecure ?? false;
  // Primeiro acesso: diz se ainda dá para criar o dono (a tela de login usa isso)
  r.get("/setup", (_req, res) => {
    res.json({ available: !service.hasAnyUser() });
  });
  // Primeiro acesso: cria o dono (só funciona enquanto não existe nenhum usuário) e já o deixa logado
  // (só pelo cookie; a tela pega o usuário em GET /auth/session).
  r.post("/setup", (req, res) => {
    assertLoginCsrf(req);
    const user = service.setup(req.body);
    setSessionCookie(res, service.startSession(user.id).token, secure);
    res.status(201).json(user);
  });
  r.post("/login", (req, res) => {
    assertLoginCsrf(req);
    const result = service.login(req.body, clientIp(req));
    setSessionCookie(res, result.token, secure);
    if (hasCsrfHeader(req)) {
      const { token: _token, ...rest } = result;
      res.json(rest);
      return;
    }
    res.json(result);
  });
  // Quem está logado, sem 401: { user } ou { user: null } (cookie ou Bearer). A tela usa na carga
  // inicial (quem não está logado não vê erro no console).
  r.get("/session", (req, res) => {
    let token: string | null = null;
    try {
      token = readToken(req)?.token ?? null;
    } catch {
      token = null; // Authorization malformado: simplesmente não está logado
    }
    res.json({ user: service.sessionUser(token) });
  });
  // Sai: apaga a sessão (se ainda existir) e o cookie. Sem login válido também responde 204.
  r.post("/logout", (req, res) => {
    const found = readToken(req);
    if (found) {
      assertCsrf(req, found.via);
      service.logout(found.token);
    }
    clearSessionCookie(res, secure);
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
