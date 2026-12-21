import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AuthUser, Role } from "../shared/auth.js";
import { ForbiddenError, UnauthorizedError } from "../shared/errors.js";
import type { UsersService } from "../modules/users/users.service.js";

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

/** Lê o header `Authorization: Bearer <token>` e identifica o usuário. */
export function requireAuth(users: UsersService): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) throw new UnauthorizedError();
    req.user = users.authenticate(token);
    req.token = token;
    next();
  };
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
