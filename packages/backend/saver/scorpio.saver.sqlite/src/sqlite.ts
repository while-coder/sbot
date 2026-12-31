import { DatabaseSync } from "node:sqlite";

export function openSqlite(file: string): DatabaseSync {
    const db = new DatabaseSync(file, { timeout: 5000 });
    db.exec("PRAGMA journal_mode = WAL");
    return db;
}

export function sqliteTransaction<T>(db: DatabaseSync, fn: () => T): T {
    db.exec("BEGIN");
    try {
        const result = fn();
        db.exec("COMMIT");
        return result;
    } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
    }
}
