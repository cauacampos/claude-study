import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { openDatabase } from "../src/db/connection.js";
import { createApp } from "../src/app.js";
import type { Role } from "../src/shared/auth.js";

export const PASSWORD = "senha123";

/**
 * Sobe a API em uma porta livre, com banco em memória e um usuário de cada perfil.
 * `as(role)` devolve funções get/post/patch/del já autenticadas como aquele perfil.
 */
export async function startApi() {
  const db = openDatabase(":memory:");
  const { app, services } = createApp(db);
  const server: Server = app.listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const isJson = res.headers.get("content-type")?.includes("application/json");
    return { status: res.status, body: isJson && text ? JSON.parse(text) : null, text, headers: res.headers };
  };

  const dono = services.users.setup({ name: "Dono", username: "dono", password: PASSWORD });
  for (const role of ["gerente", "caixa", "garcom", "cozinha"] as const) {
    services.users.create({ name: role, username: role, password: PASSWORD, role }, dono);
  }
  services.cash.open({ openingCents: 10000 }, dono.id);

  const tokens = new Map<Role, string>();
  const as = async (role: Role) => {
    if (!tokens.has(role)) {
      const login = await call("POST", "/auth/login", { username: role, password: PASSWORD });
      tokens.set(role, login.body.token);
    }
    const token = tokens.get(role)!;
    return {
      get: (path: string) => call("GET", path, undefined, token),
      post: (path: string, body: unknown = {}) => call("POST", path, body, token),
      patch: (path: string, body: unknown) => call("PATCH", path, body, token),
      put: (path: string, body: unknown) => call("PUT", path, body, token),
      del: (path: string) => call("DELETE", path, undefined, token),
    };
  };

  return { db, services, base, call, as, close: () => server.close() };
}
