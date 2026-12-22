import { isIP } from "node:net";

/** Nomes que o Express entende como faixas de rede (ver docs de "trust proxy"). */
const NAMED = new Set(["loopback", "linklocal", "uniquelocal"]);

/**
 * Interpreta a variável TRUST_PROXY (em quem confiar no header X-Forwarded-For) e devolve
 * o valor para `app.set("trust proxy", ...)`.
 *
 * - vazia / não definida -> "loopback": só confia no header quando quem conecta é o próprio
 *   computador (o proxy do Vite ou um nginx na mesma máquina). Quem vem de fora e manda o
 *   header é ignorado: vale o IP da conexão.
 * - "false" ou "0" -> não confia em ninguém (sempre o IP da conexão).
 * - "true" -> tratado como "loopback". Confiar em tudo deixaria qualquer um escolher o próprio
 *   IP (e fugir do limite de tentativas) mandando o header.
 * - número (ex.: "2") -> quantidade de proxies na frente.
 * - lista separada por vírgula -> IPs/redes (CIDR) dos proxies, ou loopback/linklocal/uniquelocal.
 */
export function parseTrustProxy(value: string | undefined): false | number | string | string[] {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "" || v === "true" || v === "loopback") return "loopback";
  if (v === "false" || v === "0") return false;
  if (/^\d+$/.test(v)) return Number(v);
  const list = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const item of list) {
    const [addr, bits, extra] = item.split("/");
    const okBits = bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= (isIP(addr ?? "") === 6 ? 128 : 32));
    if (!NAMED.has(item) && !(isIP(addr ?? "") && okBits && extra === undefined)) {
      throw new Error(`TRUST_PROXY inválido: "${item}". Use false, true, um número ou IPs separados por vírgula.`);
    }
  }
  return list;
}
