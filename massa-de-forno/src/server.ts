import { openDatabase } from "./db/connection.js";
import { createApp } from "./app.js";

const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = process.env.DB_PATH ?? "data/massa-de-forno.db";

const db = openDatabase(DB_PATH);
const { app } = createApp(db);

app.listen(PORT, () => {
  console.log(`Massa de Forno API rodando em http://localhost:${PORT} (banco: ${DB_PATH})`);
});
