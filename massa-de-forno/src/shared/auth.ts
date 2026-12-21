import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Perfis de acesso:
 * - dono / gerente: tudo (cadastros, descontos, cancelamentos, financeiro, relatórios)
 * - caixa: recebe pagamentos, fecha contas, contas a receber
 * - garcom: abre mesas, lança e acompanha pedidos
 * - cozinha: vê a fila e avança o preparo dos pedidos
 */
export const ROLES = ["dono", "gerente", "caixa", "garcom", "cozinha"] as const;
export type Role = (typeof ROLES)[number];

/** Grupos de perfis usados nas permissões das rotas. */
export const ADMIN: Role[] = ["dono", "gerente"];
export const CASHIER: Role[] = [...ADMIN, "caixa"];
export const FLOOR: Role[] = [...CASHIER, "garcom"]; // salão
export const KITCHEN: Role[] = [...ADMIN, "cozinha"];
export const EVERYONE: Role[] = [...ROLES];

export interface AuthUser {
  id: number;
  name: string;
  username: string;
  role: Role;
}

export function isAdmin(user: AuthUser): boolean {
  return ADMIN.includes(user.role);
}

/** Gera o hash da senha com scrypt e um sal aleatório. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

/** Token aleatório entregue ao usuário no login. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** No banco guardamos só o hash do token. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
