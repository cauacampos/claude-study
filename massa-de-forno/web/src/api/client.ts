/**
 * Cliente da API. Todas as chamadas passam por /api (o Vite repassa para a API).
 * O token de login fica no localStorage; um 401 encerra a sessão.
 */

const TOKEN_KEY = "mdf.token";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

let onUnauthorized: (() => void) | null = null;

/** O AuthContext registra aqui o que fazer quando a sessão expira. */
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

/**
 * "Aparelho conhecido": a API devolve um `deviceToken` a cada login certo; ele vai no
 * próximo login do mesmo usuário e deixa este aparelho entrar mesmo quando alguém está
 * errando a senha desse usuário de propósito em outro lugar. Uma chave por usuário. Não é
 * login (sozinho não entra em nada), por isso fica guardado ao sair.
 */
const deviceKey = (username: string) => `mdf.device.${username.trim().toLowerCase()}`;

export function getDeviceToken(username: string) {
  return localStorage.getItem(deviceKey(username)) ?? undefined;
}

export function setDeviceToken(username: string, token: string) {
  localStorage.setItem(deviceKey(username), token);
}

type Query = Record<string, string | number | boolean | undefined | null>;

export async function api<T>(
  path: string,
  /** text: a resposta é texto puro (ex.: pré-conta), não JSON. */
  opts: { method?: string; body?: unknown; query?: Query; text?: boolean } = {},
): Promise<T> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  // toString() em vez de params.size: size não existe em navegadores mais antigos.
  const search = params.toString();
  const qs = search ? `?${search}` : "";
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(`/api${path}${qs}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError("Não foi possível falar com o servidor. A API está rodando?", 0);
  }

  if (res.status === 204) return undefined as T;
  if (opts.text && res.ok) return (await res.text()) as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Só encerra a sessão se o 401 é do token atual (não de uma resposta atrasada
    // de antes de um novo login).
    if (res.status === 401 && token && getToken() === token) onUnauthorized?.();
    const message =
      (data && typeof data.error === "string" && data.error) ||
      (res.status >= 500 ? "Erro no servidor. Tente de novo." : `Erro ${res.status}`);
    throw new ApiError(message, res.status);
  }
  return data as T;
}
