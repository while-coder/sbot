import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openSqlite, sqliteTransaction } from "scorpio.saver.sqlite";
import { DEFAULT_TRIGGER_FIRES_LIMIT, MAX_TRIGGER_FIRES_PER_ITEM } from "../limits";
import { AgendaStatus, type AgendaItem, type AgendaTriggerFire } from "../types";
import { AgendaSyncQueue } from "./AgendaSyncQueue";
import type { IAgendaStore } from "./IAgendaStore";

type ItemRow = Omit<AgendaItem, "schedule"> & { schedule: string };
type FireRow = Omit<AgendaTriggerFire, "delivered"> & { delivered: number };
const ITEM_FIELDS = [
    "content", "status", "priority", "assignee", "assigneeName", "dueAt", "source",
    "schedule", "createdAt", "updatedAt", "doneAt",
] as const;

function readItem({ schedule, ...item }: ItemRow): AgendaItem {
    return { ...item, schedule: JSON.parse(schedule) };
}

export class AgendaStore implements IAgendaStore {
    private connection?: DatabaseSync;
    private disposed = false;
    private lock = Promise.resolve();
    private readonly lockContext = new AsyncLocalStorage<{ active: boolean }>();

    readonly syncQueue: AgendaSyncQueue;

    constructor(private readonly dbPath: string) {
        this.syncQueue = new AgendaSyncQueue(dbPath + ".sync");
    }

    private get db(): DatabaseSync {
        if (this.disposed) throw new Error("AgendaStore has been disposed");
        if (!this.connection) {
            mkdirSync(path.dirname(this.dbPath), { recursive: true });
            const db = openSqlite(this.dbPath);
            db.exec(`
                CREATE TABLE IF NOT EXISTS items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    content TEXT NOT NULL,
                    status TEXT NOT NULL,
                    priority TEXT NOT NULL,
                    assignee TEXT NOT NULL,
                    assigneeName TEXT,
                    dueAt INTEGER,
                    source TEXT NOT NULL,
                    schedule TEXT NOT NULL,
                    createdAt INTEGER NOT NULL,
                    updatedAt INTEGER NOT NULL,
                    doneAt INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_items_status ON items (status);
                CREATE TABLE IF NOT EXISTS trigger_fire (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    itemId INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
                    scheduledAt INTEGER NOT NULL,
                    firedAt INTEGER NOT NULL,
                    delivered INTEGER NOT NULL,
                    action TEXT NOT NULL,
                    message TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_trigger_fire_item ON trigger_fire (itemId, firedAt DESC, id DESC);
            `);
            this.connection = db;
        }
        return this.connection;
    }

    async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
        if (this.lockContext.getStore()?.active) return fn();
        const previous = this.lock;
        let release!: () => void;
        this.lock = new Promise(resolve => { release = resolve; });
        await previous;
        const context = { active: true };
        try {
            return await this.lockContext.run(context, fn);
        } finally {
            context.active = false;
            release();
        }
    }

    async listItems(): Promise<AgendaItem[]> {
        if (!existsSync(this.dbPath)) return [];
        return (this.db.prepare("SELECT * FROM items ORDER BY id").all() as ItemRow[]).map(readItem);
    }

    async listScheduledItems(): Promise<AgendaItem[]> {
        if (!existsSync(this.dbPath)) return [];
        const rows = this.db.prepare("SELECT * FROM items WHERE status = ? ORDER BY id").all(AgendaStatus.Pending) as ItemRow[];
        return rows.map(readItem).filter(item => item.schedule.enabled);
    }

    async findItem(itemId: number): Promise<AgendaItem | null> {
        if (!existsSync(this.dbPath)) return null;
        const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(itemId) as ItemRow | undefined;
        return row ? readItem(row) : null;
    }

    async createItem(item: Omit<AgendaItem, "id">): Promise<AgendaItem> {
        return this.runExclusive(() => {
            const result = this.db.prepare(`
                INSERT INTO items (${ITEM_FIELDS.join(", ")})
                VALUES (${ITEM_FIELDS.map(key => `@${key}`).join(", ")})
            `).run({ ...item, schedule: JSON.stringify(item.schedule) });
            return { ...item, id: Number(result.lastInsertRowid) };
        });
    }

    async updateItem(itemId: number, fields: Partial<Omit<AgendaItem, "id">>): Promise<AgendaItem | null> {
        return this.runExclusive(async () => {
            if (!existsSync(this.dbPath)) return null;
            const keys = ITEM_FIELDS.filter(key => fields[key] !== undefined);
            if (keys.length > 0) {
                const values = keys.map(key => key === "schedule" ? JSON.stringify(fields.schedule) : fields[key]!);
                this.db.prepare(`UPDATE items SET ${keys.map(key => `${key} = ?`).join(", ")} WHERE id = ?`)
                    .run(...values, itemId);
            }
            return this.findItem(itemId);
        });
    }

    async insertTriggerFire(fire: Omit<AgendaTriggerFire, "id">): Promise<void> {
        await this.runExclusive(() => {
            if (!existsSync(this.dbPath)) return;
            sqliteTransaction(this.db, () => {
                this.db.prepare(`
                    INSERT INTO trigger_fire (itemId, scheduledAt, firedAt, delivered, action, message)
                    SELECT @itemId, @scheduledAt, @firedAt, @delivered, @action, @message
                    WHERE EXISTS (SELECT 1 FROM items WHERE id = @itemId)
                `).run({ ...fire, delivered: Number(fire.delivered) });
                this.db.prepare(`
                    DELETE FROM trigger_fire WHERE itemId = @itemId AND id IN (
                        SELECT id FROM trigger_fire WHERE itemId = @itemId
                        ORDER BY firedAt DESC, id DESC LIMIT -1 OFFSET @limit
                    )
                `).run({ itemId: fire.itemId, limit: MAX_TRIGGER_FIRES_PER_ITEM });
            });
        });
    }

    async listTriggerFires(itemId: number, limit = DEFAULT_TRIGGER_FIRES_LIMIT): Promise<AgendaTriggerFire[]> {
        if (!existsSync(this.dbPath)) return [];
        const rows = this.db.prepare(`
            SELECT * FROM trigger_fire WHERE itemId = ?
            ORDER BY firedAt DESC, id DESC LIMIT ?
        `).all(itemId, Math.min(Math.max(1, limit), MAX_TRIGGER_FIRES_PER_ITEM)) as FireRow[];
        return rows.map(row => ({ ...row, delivered: Boolean(row.delivered) }));
    }

    async deleteItem(itemId: number): Promise<AgendaItem | null> {
        return this.runExclusive(async () => {
            const item = await this.findItem(itemId);
            if (item) this.db.prepare("DELETE FROM items WHERE id = ?").run(itemId);
            return item;
        });
    }

    async deleteAll(): Promise<void> {
        await this.runExclusive(async () => {
            this.dispose();
            for (const suffix of ["", "-wal", "-shm", ".sync", ".sync-wal", ".sync-shm"]) {
                await rm(this.dbPath + suffix, { force: true });
            }
        });
    }

    dispose(): void {
        this.disposed = true;
        this.syncQueue.dispose();
        this.connection?.close();
        this.connection = undefined;
    }
}
