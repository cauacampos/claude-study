import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AuthUser, Role } from "../shared/auth.js";
import { ForbiddenError, UnauthorizedError } from "../shared/errors.js";
import type { UsersService } from "../modules/users/users.service.js";
import { SESSION_HOURS } from "../modules/users/users.service.js";

// Acrescenta `req.user` e `req.token` ao tipo Request do Express.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      token?: string;
    }
  }
}

/** Cookie da sessão das telas (HttpOnly: o JavaScript da página não lê o token). */
export const SESSION_COOKIE = "mdf_session";
/**
 * Cabeçalho exigido (com este valor) em toda requisição autenticada pelo cookie que não seja
 * GET/HEAD: outro site consegue fazer o navegador mandar o cookie, mas não consegue pôr um
 * cabeçalho próprio sem o CORS liberar (a API não libera) — proteção contra CSRF.
 */
export const CSRF_HEADER = "x-requested-with";
export const CSRF_VALUE = "massa-de-forno";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Token da requisição: `Authorization: Bearer` (API, testes) ou o cookie `mdf_session` (telas). */
export function readToken(req: Request): { token: string; via: "bearer" | "cookie" } | null {
  const header = req.headers.authorization;
  if (header) {
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) throw new UnauthorizedError();
    return { token, via: "bearer" };
  }
  const token = readCookie(req, SESSION_COOKIE);
  return token ? { token, via: "cookie" } : null;
}

/** Recusa (403) requisição que muda dados, autenticada pelo cookie, sem o cabeçalho anti-CSRF. */
export function assertCsrf(req: Request, via: "bearer" | "cookie"): void {
  if (via === "cookie" && !SAFE_METHODS.has(req.method) && req.headers[CSRF_HEADER] !== CSRF_VALUE) {
    throw new ForbiddenError("Requisição recusada (falta o cabeçalho X-Requested-With: massa-de-forno)");
  }
}

/** A requisição trouxe `X-Requested-With: massa-de-forno` (as telas sempre mandam). */
export function hasCsrfHeader(req: Request): boolean {
  return req.headers[CSRF_HEADER] === CSRF_VALUE;
}

/**
 * A requisição veio de um navegador? Navegadores mandam `Origin` nos POST e `Sec-Fetch-Site` em
 * toda requisição; clientes da API (curl, scripts, o fetch do Node) não mandam nenhum dos dois.
 */
export function fromBrowser(req: Request): boolean {
  return req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined;
}

/**
 * Login e primeiro acesso vindos de navegador exigem o cabeçalho anti-CSRF (contra outro site
 * logar a vítima numa conta do atacante, ou criar o dono num sistema recém-instalado).
 */
export function assertLoginCsrf(req: Request): void {
  if (fromBrowser(req) && !hasCsrfHeader(req)) {
    throw new ForbiddenError("Requisição recusada (falta o cabeçalho X-Requested-With: massa-de-forno)");
  }
}

/** Identifica o usuário pelo Bearer ou pelo cookie da sessão (com a checagem anti-CSRF). */
export function requireAuth(users: UsersService): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const found = readToken(req);
    if (!found) throw new UnauthorizedError();
    assertCsrf(req, found.via);
    req.user = users.authenticate(found.token);
    req.token = found.token;
    next();
  };
}

/**
 * Grava o cookie da sessão: HttpOnly, SameSite=Strict, Path=/, Max-Age da sessão e Secure
 * quando `secure` (COOKIE_SECURE=true, obrigatório em produção com https).
 */
export function setSessionCookie(res: Response, token: string, secure: boolean): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    path: "/",
    secure,
    maxAge: SESSION_HOURS * 3600_000,
  });
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: "strict", path: "/", secure });
}

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    const value = part.slice(i + 1).trim();
    try {
      return decodeURIComponent(value) || null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Só deixa passar os perfis informados. Ex.: allow(ADMIN). */
export function allow(roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new UnauthorizedError();
    if (!roles.includes(req.user.role)) throw new ForbiddenError();
    next();
  };
}

/** Usuário logado (as rotas protegidas sempre têm um). */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}

/** Desconto só por dono/gerente. */
export function assertCanDiscount(req: Request, body: unknown): void {
  const hasDiscount =
    typeof body === "object" && body !== null && "discountCents" in body && (body as any).discountCents !== undefined;
  const user = currentUser(req);
  if (hasDiscount && user.role !== "dono" && user.role !== "gerente") {
    throw new ForbiddenError("Só dono ou gerente pode dar desconto");
  }
}
