import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getToken, setToken, setUnauthorizedHandler } from "../api/client";
import type { LoginResponse, Role, User } from "../api/types";

interface AuthState {
  user: User | null;
  /** true enquanto confere um token salvo de uma visita anterior. */
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(() => Boolean(getToken()));

  const clear = useCallback(() => {
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(clear);
    if (getToken()) {
      api<User>("/auth/me")
        .then(setUser)
        .catch(clear)
        .finally(() => setLoading(false));
    }
    return () => setUnauthorizedHandler(null);
  }, [clear]);

  const login = useCallback(async (username: string, password: string) => {
    const r = await api<LoginResponse>("/auth/login", { method: "POST", body: { username, password } });
    setToken(r.token);
    setUser(r.user);
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    clear();
  }, [clear]);

  return <AuthContext.Provider value={{ user, loading, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth fora do AuthProvider");
  return ctx;
}

/** Mesmos grupos de perfis da API (src/shared/auth.ts). */
export const ADMIN: Role[] = ["dono", "gerente"];
export const CASHIER: Role[] = [...ADMIN, "caixa"];
export const FLOOR: Role[] = [...CASHIER, "garcom"];
export const KITCHEN: Role[] = [...ADMIN, "cozinha"];

export function can(user: User | null, roles: Role[]) {
  return Boolean(user && roles.includes(user.role));
}
