import { SessionDeliveryMode, TimeUtils, formatError, type ILogger } from "scorpio.ai";
import { AgendaStatus, AgendaTriggerKind, isAgendaTriggerKind, type AgendaItem, type AgendaSchedule } from "../types";
import { computeNextAfterFire, DEFAULT_GRACE_MS } from "../time";
import type { IAgendaStore } from "../Storage/IAgendaStore";
import type { IAgendaTriggerEngine } from "./IAgendaTriggerEngine";
import { TimerExecutor } from "./TimerExecutor";

export interface AgendaDeliveryRequest {
    agendaId: string;
    item: AgendaItem;
}

export type AgendaDeliveryHandler = (request: AgendaDeliveryRequest) => Promise<{ ok: boolean; error?: string }>;

const ABSOLUTE_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const ABSOLUTE_RETRY_DEADLINE_MS = 30 * 60 * 1000;
const BUSY_RETRY_MS = 1000;

function isScheduled(item: AgendaItem | null): item is AgendaItem {
    return item?.status === AgendaStatus.Pending && item.schedule.enabled && isAgendaTriggerKind(item.schedule.kind);
}

export class AgendaTriggerEngine implements IAgendaTriggerEngine {
    private readonly executor = new TimerExecutor<NodeJS.Timeout>({
        stop: handle => clearTimeout(handle),
        concurrencyGuard: true,
    });
    private started = false;
    private startPromise?: Promise<void>;

    constructor(
        private readonly agendaId: string,
        private readonly store: IAgendaStore,
        private readonly delivery: AgendaDeliveryHandler,
        private readonly logger?: ILogger,
        private readonly agendaName = agendaId,
    ) {}

    start(): Promise<void> {
        if (!this.startPromise) this.startPromise = this.loadScheduledItems();
        return this.startPromise;
    }

    private async loadScheduledItems(): Promise<void> {
        this.started = true;
        const items = await this.store.listScheduledItems();
        for (const item of items) await this.reload(item.id);
    }

    stopAll(): void {
        this.started = false;
        this.startPromise = undefined;
        this.executor.stopAll();
    }

    cancel(itemId: number): void {
        this.executor.cancel(itemId);
    }

    async reload(itemId: number): Promise<void> {
        await this.store.runExclusive(async () => {
            this.cancel(itemId);
            const item = await this.store.findItem(itemId);
            if (!isScheduled(item)) return;

            const schedule = item.schedule;
            let nextFireAt = schedule.nextFireAt;
            const now = Date.now();
            const grace = schedule.window ? TimeUtils.MINUTE_MS : DEFAULT_GRACE_MS;
            if (nextFireAt == null || nextFireAt <= now - grace) {
                nextFireAt = computeNextAfterFire(schedule, now);
                if (nextFireAt == null) {
                    await this.expire(item, now);
                    return;
                }
                await this.store.updateItem(itemId, { schedule: { ...schedule, nextFireAt }, updatedAt: now });
            }
            this.schedule(itemId, nextFireAt);
        });
    }

    private schedule(itemId: number, time: number): void {
        if (!this.started) return;
        const delay = Math.min(Math.max(0, time - Date.now()), TimeUtils.MAX_TIMEOUT_MS);
        this.executor.set(itemId, setTimeout(() => {
            void this.onTimer(itemId).catch(error => {
                this.logger?.error(`[日程:${this.agendaName}] 任务 #${itemId} 调度失败：${formatError(error)}`);
            });
        }, delay));
    }

    private async onTimer(itemId: number): Promise<void> {
        if (!this.started) return;
        const ran = await this.executor.execute(itemId, async () => {
            const item = await this.store.findItem(itemId);
            if (!this.started || !isScheduled(item) || item.schedule.nextFireAt == null) return;
            const scheduledAt = item.schedule.nextFireAt;
            const firedAt = Date.now();
            if (scheduledAt > firedAt) {
                this.schedule(itemId, scheduledAt);
                return;
            }
            if (item.schedule.window && firedAt - scheduledAt >= TimeUtils.MINUTE_MS) {
                await this.reload(itemId);
                return;
            }

            const delivered = await this.dispatch(item, scheduledAt, firedAt);
            await this.store.runExclusive(async () => {
                const current = await this.store.findItem(itemId);
                if (isScheduled(current) && this.sameOccurrence(item.schedule, current.schedule)) {
                    await this.advance(current, delivered);
                }
            });
        });
        // A manual execution can still be running when the scheduled timer fires.
        if (!ran) this.schedule(itemId, Date.now() + BUSY_RETRY_MS);
    }

    private sameOccurrence(before: AgendaSchedule, current: AgendaSchedule): boolean {
        return before.nextFireAt === current.nextFireAt && before.expr === current.expr
            && before.kind === current.kind && before.fireCount === current.fireCount;
    }

    async fireManual(itemId: number): Promise<{ ok: boolean }> {
        let ok = false;
        const ran = await this.executor.execute(itemId, async () => {
            const item = await this.store.findItem(itemId);
            if (!item) throw new Error(`Agenda item ${itemId} not found`);
            if (!isAgendaTriggerKind(item.schedule.kind)) throw new Error("Unsupported schedule kind");
            const now = Date.now();
            ok = await this.dispatch(item, now, now);
        });
        if (!ran) throw new Error(`Agenda item ${itemId} is currently running`);
        return { ok };
    }

    private async dispatch(item: AgendaItem, scheduledAt: number, firedAt: number): Promise<boolean> {
        const { action, message } = item.schedule;
        let result: Awaited<ReturnType<AgendaDeliveryHandler>>;
        try {
            result = await this.delivery({ agendaId: this.agendaId, item });
        } catch (error) {
            result = { ok: false, error: formatError(error) };
        }
        const brief = message.replace(/\s+/g, " ").trim();
        const content = brief.length > 100 ? `${brief.slice(0, 99)}…` : brief;
        const outcome = result.ok
            ? (action === SessionDeliveryMode.Invoke ? "已触发 AI 执行" : "已发送")
            : (result.error ? `发送失败：${result.error}` : "发送失败");
        await this.store.insertTriggerFire({
            itemId: item.id, scheduledAt, firedAt, delivered: result.ok, action,
            message: `内容：${content}\n结果：${outcome}`,
        });
        if (!result.ok) this.logger?.warn(`[日程:${this.agendaName}] 任务 #${item.id} ${outcome}`);
        return result.ok;
    }

    private async advance(item: AgendaItem, delivered: boolean): Promise<void> {
        const schedule = item.schedule;
        const now = Date.now();
        if (!delivered && schedule.kind === AgendaTriggerKind.Absolute) {
            const retryAt = now + ABSOLUTE_RETRY_INTERVAL_MS;
            if (retryAt - Date.parse(schedule.expr) >= ABSOLUTE_RETRY_DEADLINE_MS) {
                await this.expire(item, now);
                return;
            }
            await this.store.updateItem(item.id, { schedule: { ...schedule, nextFireAt: retryAt }, updatedAt: now });
            this.schedule(item.id, retryAt);
            return;
        }

        const fireCount = schedule.fireCount + 1;
        const exhausted = schedule.maxFires > 0 && fireCount >= schedule.maxFires;
        const nextFireAt = exhausted ? null : computeNextAfterFire(schedule, now);
        await this.store.updateItem(item.id, {
            updatedAt: now,
            ...(nextFireAt == null && { status: AgendaStatus.Done, doneAt: now }),
            schedule: { ...schedule, fireCount, nextFireAt, lastFiredAt: now, enabled: nextFireAt != null },
        });
        if (nextFireAt != null) this.schedule(item.id, nextFireAt);
    }

    private async expire(item: AgendaItem, now: number): Promise<void> {
        await this.store.updateItem(item.id, {
            status: AgendaStatus.Expired, updatedAt: now,
            schedule: { ...item.schedule, enabled: false, nextFireAt: null },
        });
    }
}
