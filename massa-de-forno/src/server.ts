import { openDatabase } from "./db/connection.js";
import { createApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = process.env.DB_PATH ?? "data/massa-de-forno.db";

const db = openDatabase(DB_PATH);
// TRUST_PROXY: em quem confiar no X-Forwarded-For (padrão "loopback": só no proxy do Vite
// ou num nginx na mesma máquina). Ver src/http/trust-proxy.ts e o README.
const { app } = createApp(db, { trustProxy: process.env.TRUST_PROXY });

app.listen(PORT, () => {
  console.log(`Massa de Forno API rodando em http://localhost:${PORT} (banco: ${DB_PATH})`);
});
