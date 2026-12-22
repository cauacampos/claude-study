import { isIPv4, isIPv6 } from "node:net";
import type { Request, RequestHandler } from "express";
import { TooManyRequestsError } from "../shared/errors.js";

/** Teto de chaves guardadas por limitador (contra encher a memória com chaves inventadas). */
export const MAX_TRACKED_KEYS = 10_000;
/** A faxina dos vencidos roda no máximo uma vez por intervalo, não a cada requisição. */
export const PRUNE_INTERVAL_MS = 60_000;

/** Regras de descarte do BoundedMap (`now` = Date.now() ou o relógio dos testes). */
export interface BoundedMapRules<V> {
  /** Entrada que já não serve (janela passou, bloqueio acabou): sai primeiro. */
  expired?: (v: V, now: number) => boolean;
  /** Bloqueio ativo: nunca é descartado para abrir espaço. */
  locked?: (v: V, now: number) => boolean;
}

/**
 * Mapa com teto de tamanho (contra encher a memória com chaves inventadas). Chave nova com o
 * mapa cheio abre espaço assim: 1) descarta as entradas vencidas; 2) descarta as que não estão
 * bloqueadas, da mais antiga para a mais nova (ordem de inserção; atualizar uma chave a leva
 * para o fim). **Bloqueio ativo nunca sai**: se só sobraram bloqueios, a chave nova não entra
 * e `set` devolve false (quem chamou recusa a tentativa com 429). Senão um atacante lotaria o
 * mapa com chaves inventadas para apagar o bloqueio de quem ele está atacando.
 */
export class BoundedMap<V> {
  private readonly map = new Map<string, V>();
  constructor(
    private readonly max = MAX_TRACKED_KEYS,
    private readonly rules: BoundedMapRules<V> = {},
  ) {}

  get size() {
    return this.map.size;
  }
  get(key: string): V | undefined {
    return this.map.get(key);
  }
  /** Grava a chave. Devolve false (sem gravar) quando não há espaço sem tirar um bloqueio ativo. */
  set(key: string, value: V, now = Date.now()): boolean {
    if (this.map.has(key)) {
      this.map.delete(key); // reinserir = mais recente
      this.map.set(key, value);
      return true;
    }
    if (this.map.size >= this.max && !this.makeRoom(now)) return false;
    this.map.set(key, value);
    return true;
  }
  delete(key: string): void {
    this.map.delete(key);
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
  entries(): IterableIterator<[string, V]> {
    return this.map.entries();
  }
  /** Apaga o que `expired` disser, no máximo uma vez por PRUNE_INTERVAL_MS. */
  pruneEvery(now: number, expired: (v: V, key: string) => boolean): void {
    if (now - this.lastPrune < PRUNE_INTERVAL_MS) return;
    this.lastPrune = now;
    for (const [k, v] of this.map) if (expired(v, k)) this.map.delete(k);
  }
  private lastPrune = 0;

  /** Abre uma vaga (ver a classe). false = só há bloqueios ativos. */
  private makeRoom(now: number): boolean {
    const { expired, locked } = this.rules;
    if (expired) for (const [k, v] of this.map) if (expired(v, now)) this.map.delete(k);
    for (const [k, v] of this.map) {
      if (this.map.size < this.max) break;
      if (!locked?.(v, now)) this.map.delete(k);
    }
    return this.map.size < this.max;
  }
}

/**
 * Limitador simples em memória (janela fixa): no máximo `limit` acessos por chave a cada
 * `windowMs`. Os contadores zeram quando o servidor reinicia e não são divididos entre
 * vários processos; para um restaurante com um servidor só, basta.
 */
export class RateLimiter {
  private readonly hits: BoundedMap<{ count: number; resetAt: number }>;

  constructor(
    private readonly opts: { limit: number; windowMs: number; now?: () => number; maxKeys?: number },
  ) {
    this.hits = new BoundedMap(opts.maxKeys ?? MAX_TRACKED_KEYS, {
      expired: (v, now) => v.resetAt <= now,
      // >= : quem chegou no limite já é recusado no próximo acesso (e o `peek` já o recusa)
      locked: (v, now) => v.resetAt > now && v.count >= opts.limit,
    });
  }

  /**
   * Conta um acesso. Devolve quantos segundos faltam para liberar, ou 0 se pode passar.
   * Mapa lotado só de chaves bloqueadas: a chave nova não entra e o acesso é recusado
   * (espera de uma janela), em vez de apagar o bloqueio de outra chave.
   */
  hit(key: string, weight = 1): number {
    const now = this.clock();
    this.hits.pruneEvery(now, (v) => v.resetAt <= now);
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.opts.windowMs };
      if (!this.hits.set(key, entry, now)) return Math.max(1, Math.ceil(this.opts.windowMs / 1000));
    }
    entry.count += weight; // weight 0: só reserva a vaga da chave, sem contar
    return this.waitFor(entry, now);
  }

  /** Só consulta, sem contar: segundos até caber mais um acesso (0 = cabe agora). */
  peek(key: string): number {
    const now = this.clock();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now || entry.count < this.opts.limit) return 0;
    return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  }

  get size() {
    return this.hits.size;
  }

  private waitFor(entry: { count: number; resetAt: number }, now: number) {
    return entry.count > this.opts.limit ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }

  private clock() {
    return (this.opts.now ?? Date.now)();
  }
}

/** Recusa com 429 (o handler de erro põe o Retry-After). */
export function tooMany(message: string, wait: number): never {
  throw new TooManyRequestsError(message, wait);
}

/** Middleware: recusa com 429 (e Retry-After) quando a chave passa do limite. */
export function rateLimit(opts: {
  limit: number;
  windowMs: number;
  key: (req: Request) => string;
  message: string;
  now?: () => number;
}): RequestHandler {
  const limiter = new RateLimiter(opts);
  return (req, _res, next) => {
    const wait = limiter.hit(opts.key(req));
    if (wait > 0) tooMany(opts.message, wait);
    next();
  };
}

/**
 * Chave do cliente para os limites: o IP (com `trust proxy`, o do X-Forwarded-For). IPv4
 * mapeado em IPv6 ("::ffff:1.2.3.4") vira o IPv4; IPv6 é agrupado pela rede /64, porque
 * cada aparelho costuma ter uma faixa /64 inteira e trocaria de endereço para fugir do limite.
 */
export function clientIp(req: Request): string {
  return ipKey(req.ip ?? req.socket.remoteAddress ?? "");
}

export function ipKey(raw: string): string {
  const ip = raw.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped && isIPv4(mapped[1]!)) return mapped[1]!;
  if (isIPv4(ip)) return ip;
  if (isIPv6(ip)) return `${expandIPv6(ip).slice(0, 4).join(":")}::/64`;
  return "desconhecido";
}

/** "2001:db8::1" -> ["2001","db8","0","0","0","0","0","1"] (8 grupos, sem zona "%eth0"). */
function expandIPv6(ip: string): string[] {
  let addr = ip.split("%")[0]!.toLowerCase();
  // IPv4 no final ("::1.2.3.4"): vira dois grupos hexadecimais
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4) {
    const [a, b, c, d] = v4[1]!.split(".").map(Number) as [number, number, number, number];
    addr = addr.slice(0, -v4[1]!.length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = addr.split("::") as [string, string | undefined];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  return groups.map((g) => String(parseInt(g || "0", 16).toString(16)));
}
