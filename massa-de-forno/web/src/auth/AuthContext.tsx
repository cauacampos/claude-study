import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import {
  ApiError,
  api,
  currentSessionGeneration,
  getDeviceToken,
  newSessionGeneration,
  setDeviceToken,
  setUnauthorizedHandler,
} from "../api/client";
import type { LoginResponse, Role, User } from "../api/types";

interface AuthState {
  user: User | null;
  /** true enquanto confere (GET /auth/session) se o cookie de uma visita anterior ainda vale. */
  loading: boolean;
  /** Erro (que não é 401) ao conferir o login; o cookie continua lá. */
  restoreError: string | null;
  retry: () => void;
  login: (username: string, password: string) => Promise<void>;
  /** Assume a sessão que a API acabou de abrir no cookie (ex.: logo depois do primeiro acesso). */
  adoptSession: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * Login da tela. O token fica só no cookie HttpOnly da API (a tela não o guarda nem o lê, e a
 * API nem o devolve no corpo para a tela); para saber se está logada, a tela pergunta
 * `GET /auth/session`, que responde 200 com `{ user: null }` sem login (sem 401 no console).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const clear = useCallback(() => {
    newSessionGeneration();
    setUser(null);
    setRestoreError(null);
  }, []);

  /** Confere o login (cookie). Só um 401 apaga o login; falha de rede ou do servidor
   * deixa a tela oferecer "tentar de novo". */
  const restore = useCallback(() => {
    setLoading(true);
    setRestoreError(null);
    // Se a pessoa entrar (ou sair) enquanto isto responde, a geração muda: a resposta antiga
    // não pode trocar o usuário nem apagar o login novo.
    const generation = currentSessionGeneration();
    const stillSame = () => currentSessionGeneration() === generation;
    api<{ user: User | null }>("/auth/session")
      .then((r) => stillSame() && setUser(r.user))
      .catch((err) => {
        if (!stillSame()) return;
        if (err instanceof ApiError && err.status === 401) setUser(null);
        else setRestoreError(err instanceof Error ? err.message : "Não foi possível conferir o login.");
      })
      .finally(() => stillSame() && setLoading(false));
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(clear);
    restore();
    return () => setUnauthorizedHandler(null);
  }, [clear, restore]);

  const login = useCallback(async (username: string, password: string) => {
    const deviceToken = getDeviceToken(username);
    const r = await api<LoginResponse>("/auth/login", { method: "POST", body: { username, password, deviceToken } });
    newSessionGeneration();
    // O token veio também no corpo (para clientes da API); a tela não o guarda: vale o cookie.
    setDeviceToken(r.user.username, r.deviceToken);
    setUser(r.user);
    setRestoreError(null);
    setLoading(false);
  }, []);

  const adoptSession = useCallback(async () => {
    const r = await api<{ user: User | null }>("/auth/session");
    if (!r.user) throw new Error("A conta foi criada, mas o login não abriu. Entre pela tela de login.");
    newSessionGeneration();
    setUser(r.user);
    setRestoreError(null);
    setLoading(false);
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    clear();
    setLoading(false);
  }, [clear]);

  return (
    <AuthContext.Provider value={{ user, loading, restoreError, retry: restore, login, adoptSession, logout }}>
      {children}
    </AuthContext.Provider>
  );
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
