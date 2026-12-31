import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openSqlite } from "scorpio.saver.sqlite";
import type { ChatMessage } from "scorpio.ai";
import { ERROR_MESSAGE_MAX_LEN, PENDING_JOB_LIST_HARD_CAP } from "../limits";

export type AgendaPendingJobStatus = 'pending' | 'failed';

export interface PendingAgendaJobRow {
    id: number;
    channelSessionId: number;
    messages: ChatMessage[];
    status: AgendaPendingJobStatus;
    attemptCount: number;
    errorMessage: string | null;
    createdAt: number;
    updatedAt: number;
}

/** Persistent conversation extraction queue, separate from scheduled tasks and run history. */
export class AgendaSyncQueue {
    private connection?: DatabaseSync;
    private closed = false;

    constructor(private readonly file: string) {}

    private get db(): DatabaseSync {
        if (this.closed) throw new Error("Agenda sync queue has been disposed");
        if (!this.connection) {
            mkdirSync(path.dirname(this.file), { recursive: true });
            const db = openSqlite(this.file);
            db.exec(`
                CREATE TABLE IF NOT EXISTS agenda_pending_jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    job_type TEXT NOT NULL DEFAULT 'extract',
                    channel_session_id INTEGER NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL DEFAULT 'pending',
                    attempt_count INTEGER NOT NULL DEFAULT 0,
                    error_message TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agenda_pending_status_id ON agenda_pending_jobs (status, id);
                UPDATE agenda_pending_jobs SET status = 'pending' WHERE status = 'processing';
            `);
            this.connection = db;
        }
        return this.connection;
    }

    pushPendingMessages(channelSessionId: number, messages: ChatMessage[], now: number): number {
        const result = this.db.prepare(`
            INSERT INTO agenda_pending_jobs (
                job_type, channel_session_id, payload_json, status, attempt_count, created_at, updated_at
            ) VALUES (
                @jobType, @channelSessionId, @payloadJson, 'pending', 0, @now, @now
            )
        `).run({
            jobType: 'extract',
            channelSessionId,
            payloadJson: JSON.stringify({ messages }),
            now,
        });
        return Number(result.lastInsertRowid);
    }

    popPendingJob(): PendingAgendaJobRow | null {
        if (!existsSync(this.file)) return null;
        // 单条 SQL 原子地把最早 pending 转为 processing 并返回。崩溃时 'processing' 行
        // 由进程下次打开 DB 时的 sweep 转回 'pending'——不会丢 job 也不会重复消费。
        const row = this.db.prepare(`
            UPDATE agenda_pending_jobs
            SET status = 'processing', updated_at = @now
            WHERE id = (
                SELECT id FROM agenda_pending_jobs
                WHERE status = 'pending'
                ORDER BY id ASC
                LIMIT 1
            )
            RETURNING id, job_type, channel_session_id, payload_json, status, attempt_count, error_message, created_at, updated_at
        `).get({ now: Date.now() }) as any;
        if (!row) return null;
        return this.mapPendingRow(row);
    }

    deletePendingJob(id: number): void {
        this.db.prepare(`DELETE FROM agenda_pending_jobs WHERE id = ?`).run(id);
    }

    markPendingJobFailed(id: number, errorMessage: string, now: number): void {
        this.db.prepare(`
            UPDATE agenda_pending_jobs
            SET status        = 'failed',
                error_message = @errorMessage,
                attempt_count = attempt_count + 1,
                updated_at    = @now
            WHERE id = @id
        `).run({ id, errorMessage: errorMessage.slice(0, ERROR_MESSAGE_MAX_LEN), now });
    }

    listPendingJobs(limit: number): PendingAgendaJobRow[] {
        if (!existsSync(this.file)) return [];
        const rows = this.db.prepare(`
            SELECT id, job_type, channel_session_id, payload_json, status, attempt_count, error_message, created_at, updated_at
            FROM agenda_pending_jobs
            ORDER BY id DESC
            LIMIT @limit
        `).all({ limit: Math.max(1, Math.min(limit, PENDING_JOB_LIST_HARD_CAP)) }) as any[];
        return rows.map(r => this.mapPendingRow(r));
    }

    dispose(): void {
        this.closed = true;
        this.connection?.close();
        this.connection = undefined;
    }

    private mapPendingRow(r: any): PendingAgendaJobRow {
        const payload = this.parsePendingPayload(r.payload_json);
        return {
            id: r.id,
            channelSessionId: Number(r.channel_session_id) || 0,
            messages: payload.messages ?? [],
            status: this.normalizePendingStatus(r.status),
            attemptCount: r.attempt_count ?? 0,
            errorMessage: r.error_message ?? null,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        };
    }

    private parsePendingPayload(json: string | null | undefined): { messages?: ChatMessage[] } {
        try {
            const parsed = JSON.parse(json ?? '{}');
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
            const messages = Array.isArray((parsed as any).messages) ? ((parsed as any).messages as ChatMessage[]) : undefined;
            return messages ? { messages } : {};
        } catch {
            return {};
        }
    }

    private normalizePendingStatus(status: string | undefined | null): AgendaPendingJobStatus {
        return status === 'failed' ? 'failed' : 'pending';
    }
}
