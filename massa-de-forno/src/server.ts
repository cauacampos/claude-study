import { openDatabase } from "./db/connection.js";
import { createApp } from "./app.js";
import { RETENTION_INTERVAL_MS } from "./modules/privacy/privacy.service.js";

const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = process.env.DB_PATH ?? "data/massa-de-forno.db";

if (process.env.COOKIE_SECURE !== "true") {
  console.warn(
    "AVISO DE SEGURANÇA: COOKIE_SECURE não está ligado (normal só em desenvolvimento). O cookie da sessão também vai por http " +
      "sem criptografia e pode ser copiado na rede. Sirva a API por https e suba com COOKIE_SECURE=true.",
  );
}

const db = openDatabase(DB_PATH);
// TRUST_PROXY: em quem confiar no X-Forwarded-For (padrão "loopback": só no proxy do Vite
// ou num nginx na mesma máquina). Ver src/http/trust-proxy.ts e o README.
// COOKIE_SECURE=true: cookie da sessão só por https (ligue em produção).
const { app, services } = createApp(db, {
  trustProxy: process.env.TRUST_PROXY,
  cookieSecure: process.env.COOKIE_SECURE === "true",
});

/** Retenção (LGPD): ao subir e a cada 24 h. Só números no log (nada de dado pessoal). */
function runRetention() {
  try {
    const r = services.privacy.runRetention(null);
    if (r.blocked) {
      // Trava: não roda sozinha. A gestão confere e roda pela tela (Privacidade > Retenção).
      console.warn(`Retenção não rodou (trava "${r.blocked.reason}"): ${r.blocked.candidates} candidato(s) de ${r.blocked.activeCustomers} cliente(s). Confira a data do servidor; o dono roda pela tela.`);
      return;
    }
    if (r.anonymized || r.auditPurged || r.failed) {
      console.log(`Retenção: ${r.anonymized} cliente(s) anonimizado(s), ${r.skipped} pulado(s), ${r.failed} com erro, ${r.auditPurged} registro(s) antigos da trilha apagados`);
    }
  } catch (err) {
    console.error("Retenção falhou:", err instanceof Error ? err.message : err);
  }
}
runRetention();
setInterval(runRetention, RETENTION_INTERVAL_MS).unref();

app.listen(PORT, () => {
  console.log(`Massa de Forno API rodando em http://localhost:${PORT} (banco: ${DB_PATH})`);
});
