import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.js";
import { AppError } from "../shared/errors.js";

export type Database = DatabaseSync;

/**
 * Abre (ou cria) o banco SQLite e aplica o esquema.
 * Use ":memory:" para um banco temporário (útil em testes).
 */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  const hasTables = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
  if (hasTables && version !== SCHEMA_VERSION) {
    db.close();
    throw new AppError(
      `O banco ${path} foi criado com uma versão antiga do sistema (v${version}, atual v${SCHEMA_VERSION}). ` +
        "Rode `npm run seed` para recriá-lo (os dados de exemplo são refeitos).",
      500,
    );
  }
  // Apagar/sobrescrever zera o conteúdo antigo no arquivo (anonimização e retenção não deixam
  // o dado legível nas páginas livres do banco). Backups feitos antes continuam com o dado.
  db.exec("PRAGMA secure_delete = ON");
  db.exec(SCHEMA_SQL);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}

/**
 * Executa `fn` dentro de uma transação: ou tudo é gravado, ou nada é.
 * Ex.: fechar um pedido grava o pedido, baixa o estoque e cria as contas a
 * receber — se qualquer passo falhar, nenhum deles fica salvo.
 */
export function transaction<T>(db: Database, fn: () => T): T {
  if (db.isTransaction) return fn(); // já estamos dentro de uma transação
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
