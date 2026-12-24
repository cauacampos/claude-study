/**
 * Cliente da API. Todas as chamadas passam por /api (o Vite repassa para a API, mesma origem).
 * O login fica num cookie HttpOnly (`mdf_session`) que o navegador manda sozinho: o
 * JavaScript da página nunca vê o token (um XSS não consegue roubá-lo). Toda chamada manda
 * `X-Requested-With: massa-de-forno`, que a API exige fora de GET (contra CSRF). Um 401
 * encerra a sessão na tela.
 */

/** Chave antiga (antes do cookie): apagada na primeira carga. */
const LEGACY_TOKEN_KEY = "mdf.token";
localStorage.removeItem(LEGACY_TOKEN_KEY);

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

/**
 * Geração da sessão: muda a cada login/logout. Um 401 de uma resposta atrasada (de antes de
 * um novo login) não derruba o login novo.
 */
let sessionGeneration = 0;
export function newSessionGeneration() {
  return ++sessionGeneration;
}
export function currentSessionGeneration() {
  return sessionGeneration;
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
  opts: { method?: string; body?: unknown; query?: Query; text?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  // toString() em vez de params.size: size não existe em navegadores mais antigos.
  const search = params.toString();
  const qs = search ? `?${search}` : "";
  const headers: Record<string, string> = { "X-Requested-With": "massa-de-forno" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const generation = sessionGeneration;

  let res: Response;
  try {
    res = await fetch(`/api${path}${qs}`, {
      method: opts.method ?? "GET",
      headers,
      credentials: "same-origin",
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch {
    throw new ApiError("Não foi possível falar com o servidor. A API está rodando?", 0);
  }

  if (res.status === 204) return undefined as T;
  if (opts.text && res.ok) return (await res.text()) as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Só encerra a sessão se o 401 é da sessão atual (não de uma resposta atrasada de antes
    // de um novo login). A tentativa de login e a conferência do login (/auth/session, que o
    // AuthContext trata) não contam.
    if (res.status === 401 && generation === sessionGeneration && path !== "/auth/login" && path !== "/auth/session") {
      onUnauthorized?.();
    }
    const message =
      (data && typeof data.error === "string" && data.error) ||
      (res.status >= 500 ? "Erro no servidor. Tente de novo." : `Erro ${res.status}`);
    throw new ApiError(message, res.status);
  }
  return data as T;
}
