import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, api, getDeviceToken, getToken, setDeviceToken, setToken, setUnauthorizedHandler } from "../api/client";
import type { LoginResponse, Role, User } from "../api/types";

interface AuthState {
  user: User | null;
  /** true enquanto confere um token salvo de uma visita anterior. */
  loading: boolean;
  /** Erro (que não é 401) ao conferir o token salvo; o token continua guardado. */
  restoreError: string | null;
  retry: () => void;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(() => Boolean(getToken()));
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const clear = useCallback(() => {
    setToken(null);
    setUser(null);
    setRestoreError(null);
  }, []);

  /** Confere o token salvo. Só um 401 apaga o login; falha de rede ou do servidor
   * mantém o token e deixa a tela oferecer "tentar de novo". */
  const restore = useCallback(() => {
    const token = getToken();
    if (!token) {
      clear();
      setLoading(false);
      return;
    }
    setLoading(true);
    setRestoreError(null);
    // Se a pessoa entrar (ou sair) enquanto isto responde, o token muda: a resposta
    // antiga não pode trocar o usuário nem apagar o login novo.
    const stillSame = () => getToken() === token;
    api<User>("/auth/me")
      .then((u) => stillSame() && setUser(u))
      .catch((err) => {
        if (!stillSame()) return;
        if (err instanceof ApiError && err.status === 401) clear();
        else setRestoreError(err instanceof Error ? err.message : "Não foi possível conferir o login.");
      })
      .finally(() => setLoading(false));
  }, [clear]);

  useEffect(() => {
    setUnauthorizedHandler(clear);
    restore();
    return () => setUnauthorizedHandler(null);
  }, [clear, restore]);

  const login = useCallback(async (username: string, password: string) => {
    const deviceToken = getDeviceToken(username);
    const r = await api<LoginResponse>("/auth/login", { method: "POST", body: { username, password, deviceToken } });
    setToken(r.token);
    setDeviceToken(r.user.username, r.deviceToken);
    setUser(r.user);
    setRestoreError(null);
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    clear();
  }, [clear]);

  return (
    <AuthContext.Provider value={{ user, loading, restoreError, retry: restore, login, logout }}>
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
