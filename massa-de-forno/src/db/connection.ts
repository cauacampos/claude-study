import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SCHEMA_SQL } from "./schema.js";

export type Database = DatabaseSync;

/**
 * Abre (ou cria) o banco SQLite e aplica o esquema.
 * Use ":memory:" para um banco temporário (útil em testes).
 */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA_SQL);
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
