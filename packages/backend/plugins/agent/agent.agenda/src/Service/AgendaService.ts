import { inject } from "scorpio.di";
import {
    formatError, runtimeActivity, ILoggerService, type ILogger, type ChatMessage, TimeUtils,
} from "scorpio.ai";
import {
    AgendaAssignee, AgendaPriority, AgendaSource, AgendaStatus, AgendaTriggerAction, AgendaTriggerKind,
    isAgendaTriggerKind,
    type AgendaCreateArgs, type AgendaCreateResult, type AgendaItem, type AgendaListFilter,
    type AgendaSchedule, type AgendaSchedulePatch, type AgendaScheduleWindow, type AgendaUpdatePatch,
} from "../types";
import { AgendaRenderMode, formatAgendaListXml, formatAgendaXml } from "../format";
import { DEFAULT_LIST_LIMIT, DEFAULT_PENDING_JOB_LIMIT, DETAIL_FIRES_LIMIT } from "../limits";
import { AgendaActionType, IAgendaExtractor } from "../Extractor/IAgendaExtractor";
import { IAgendaTriggerEngine } from "../TriggerEngine/IAgendaTriggerEngine";
import { IAgendaStore } from "../Storage/IAgendaStore";
import type { PendingAgendaJobRow } from "../Storage/AgendaSyncQueue";
import { computeInitialNextFire, nextInScheduleWindow, normalizeScheduleWindow, relativeToMs } from "../time";
import { AgendaScheduleSchema, AgendaSchedulePatchSchema } from "../triggerSchemas";
import { IAgendaService } from "./IAgendaService";
import { agendaServicePool } from "./AgendaServicePool";

const ABSOLUTE = AgendaTriggerKind.Absolute;

function sessionId(value: number): number {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid channel session ID");
    return value;
}

function nextTime(kind: AgendaTriggerKind, expr: string, now: number, startAt?: string, window?: AgendaScheduleWindow): number {
    const start = startAt === undefined ? undefined : TimeUtils.parseAt(startAt);
    if (start !== undefined && start <= now) throw new Error("Schedule must have a future run time");
    const first = window
        ? nextInScheduleWindow(window, Number(expr), start === undefined ? now : start - 1)
        : start ?? computeInitialNextFire(kind, expr, now);
    if (first == null || !Number.isFinite(first) || first <= now) {
        throw new Error("Schedule must have a future run time");
    }
    return first;
}

function inferredDueAt(schedule: AgendaSchedule): number | null {
    if (schedule.kind === ABSOLUTE) return TimeUtils.parseAt(schedule.expr);
    if (schedule.kind === AgendaTriggerKind.Interval && !schedule.window && schedule.maxFires > 0 && schedule.nextFireAt != null) {
        return schedule.nextFireAt + (schedule.maxFires - schedule.fireCount - 1) * Number(schedule.expr);
    }
    return null;
}

export class AgendaService implements IAgendaService {
    private readonly logger?: ILogger;
    private refCount = 0;
    private agendaName = '未知配置';
    private processing = false;

    constructor(
        @inject(IAgendaStore) private readonly store: IAgendaStore,
        @inject(IAgendaTriggerEngine) private readonly engine: IAgendaTriggerEngine,
        @inject(IAgendaExtractor, { optional: true }) private readonly extractor?: IAgendaExtractor,
        @inject(ILoggerService, { optional: true }) loggerService?: ILoggerService,
    ) {
        this.logger = loggerService?.getLogger("AgendaService.ts");
    }

    setAgendaName(name: string): void { this.agendaName = name.trim() || '未知配置'; }
    get name(): string { return this.agendaName; }
    get syncEnabled(): boolean { return this.extractor !== undefined; }
    incRef(): void { this.refCount++; }

    release(): void {
        if (--this.refCount === 0) agendaServicePool.evict(this);
    }

    async create(args: AgendaCreateArgs): Promise<AgendaCreateResult> {
        const content = args.content?.trim();
        if (!content) throw new Error("content is required");
        const spec = AgendaScheduleSchema.parse(args.schedule);
        return this.store.runExclusive(async () => {
            const now = Date.now();
            const expr = spec.kind === ABSOLUTE
                ? new Date(TimeUtils.parseAt(spec.at)).toISOString()
                : String(relativeToMs(spec.every));
            const window = spec.kind !== ABSOLUTE && spec.window ? normalizeScheduleWindow(spec.window, Number(expr)) : undefined;
            const nextFireAt = nextTime(spec.kind, expr, now, spec.kind === ABSOLUTE ? undefined : spec.startAt, window);
            const schedule: AgendaSchedule = {
                kind: spec.kind,
                expr,
                ...(window && { window }),
                action: spec.action ?? AgendaTriggerAction.Notify,
                message: spec.message,
                channelSessionId: sessionId(args.schedule.channelSessionId ?? args.channelSessionId ?? 0),
                enabled: true,
                fireCount: 0,
                maxFires: spec.kind === ABSOLUTE ? 1 : spec.count ?? 0,
                lastFiredAt: null,
                nextFireAt,
            };
            const assignee = args.assignee ?? AgendaAssignee.User;
            const dueAt = args.dueAt === undefined ? inferredDueAt(schedule) : args.dueAt === null ? null : TimeUtils.parseAt(args.dueAt);
            const candidates = args.source === AgendaSource.Sync || (args.source === AgendaSource.Tool && window)
                ? await this.store.listItems() : [];
            const normalizedContent = content.replace(/\s+/g, '').toLowerCase();
            const duplicate = candidates.find(item => {
                const other = item.schedule;
                return item.status === AgendaStatus.Pending && other.channelSessionId === schedule.channelSessionId
                    && item.content.replace(/\s+/g, '').toLowerCase() === normalizedContent
                    && other.action === schedule.action && other.message === schedule.message
                    && other.kind === schedule.kind && other.expr === schedule.expr && other.maxFires === schedule.maxFires
                    && JSON.stringify(other.window) === JSON.stringify(window)
                    && (spec.kind === ABSOLUTE || !spec.startAt || other.nextFireAt === schedule.nextFireAt);
            });
            if (duplicate) return { item: duplicate, created: false, existed: true };
            const item = await this.store.createItem({
                content, schedule, status: AgendaStatus.Pending, priority: args.priority ?? AgendaPriority.Normal,
                assignee, assigneeName: assignee === AgendaAssignee.Other ? args.assigneeName?.trim() || null : null,
                dueAt, source: args.source ?? AgendaSource.Tool, createdAt: now, updatedAt: now, doneAt: null,
            });
            await this.engine.reload(item.id);
            return { item, created: true, existed: false };
        });
    }

    async list(filter?: AgendaListFilter): Promise<AgendaItem[]> {
        return AgendaService.buildList(await this.store.listItems(), filter);
    }

    static buildList(items: AgendaItem[], filter?: AgendaListFilter): AgendaItem[] {
        return AgendaService.filterAndSort(items, filter).slice(0, filter?.limit ?? DEFAULT_LIST_LIMIT);
    }

    private static filterAndSort(items: AgendaItem[], filter?: AgendaListFilter): AgendaItem[] {
        const status = filter?.status ?? AgendaStatus.Pending;
        const time = (item: AgendaItem) => item.schedule.nextFireAt ?? item.dueAt ?? item.createdAt;
        return items.filter(item => isAgendaTriggerKind(item.schedule.kind)
            && (status === 'all' || item.status === status)
            && (filter?.enabled === undefined || item.schedule.enabled === filter.enabled)
            && (filter?.channelSessionId === undefined || item.schedule.channelSessionId === filter.channelSessionId)
            && (!filter?.priority || item.priority === filter.priority)
            && (!filter?.assignee || item.assignee === filter.assignee))
            .sort((a, b) => Number(b.status === AgendaStatus.Pending) - Number(a.status === AgendaStatus.Pending)
                || time(a) - time(b));
    }

    async update(id: number, patch: AgendaUpdatePatch): Promise<AgendaItem | null> {
        return this.store.runExclusive(async () => {
            const item = await this.store.findItem(id);
            if (!item) return null;
            const now = Date.now();
            const fields: Partial<AgendaItem> = { updatedAt: now };
            if (patch.content !== undefined) {
                if (!patch.content.trim()) throw new Error("content is required");
                fields.content = patch.content.trim();
            }
            if (patch.priority !== undefined) fields.priority = patch.priority;
            if (patch.assignee !== undefined) fields.assignee = patch.assignee;
            if (patch.assignee !== undefined || patch.assigneeName !== undefined) {
                fields.assigneeName = (patch.assignee ?? item.assignee) === AgendaAssignee.Other
                    ? (patch.assigneeName === undefined ? item.assigneeName : patch.assigneeName?.trim() || null)
                    : null;
            }
            if (patch.schedule !== undefined) {
                fields.schedule = this.patchSchedule(item.schedule, patch.schedule, now);
                if (fields.schedule.expr !== item.schedule.expr || fields.schedule.kind !== item.schedule.kind
                    || fields.schedule.maxFires !== item.schedule.maxFires || patch.schedule.startAt !== undefined
                    || JSON.stringify(fields.schedule.window) !== JSON.stringify(item.schedule.window)) {
                    fields.dueAt = inferredDueAt(fields.schedule);
                }
            }
            if (patch.dueAt !== undefined) fields.dueAt = patch.dueAt === null ? null : TimeUtils.parseAt(patch.dueAt);
            const updated = await this.store.updateItem(id, fields);
            if (fields.schedule) await this.engine.reload(id);
            return updated;
        });
    }

    private patchSchedule(current: AgendaSchedule, input: AgendaSchedulePatch, now: number): AgendaSchedule {
        const patch = AgendaSchedulePatchSchema.parse(input);
        const kind = patch.kind ?? current.kind;
        if (!isAgendaTriggerKind(kind)) throw new Error("Unsupported schedule kind");
        const timing = kind === ABSOLUTE ? patch.at : patch.every;
        if (kind !== current.kind && timing === undefined) throw new Error("A new schedule rule is required when changing its type");
        if ((patch.at !== undefined && kind !== ABSOLUTE)
            || (patch.every !== undefined && kind !== AgendaTriggerKind.Interval)
            || ((patch.startAt !== undefined || patch.window) && kind === ABSOLUTE)) {
            throw new Error("Schedule fields do not match its type");
        }
        const expr = patch.at !== undefined ? new Date(TimeUtils.parseAt(patch.at)).toISOString()
            : patch.every !== undefined ? String(relativeToMs(patch.every))
            : current.expr;
        const windowInput = patch.window === undefined ? current.window : patch.window;
        const window = kind !== ABSOLUTE && windowInput
            ? normalizeScheduleWindow({ ...windowInput, timeZone: windowInput.timeZone ?? current.window?.timeZone }, Number(expr))
            : undefined;
        const changed = kind !== current.kind || expr !== current.expr || patch.startAt !== undefined
            || JSON.stringify(window) !== JSON.stringify(current.window);
        const maxFires = kind === ABSOLUTE ? 1 : patch.count ?? (kind === current.kind ? current.maxFires : 0);
        const fireCount = changed ? 0 : current.fireCount;
        if (maxFires > 0 && maxFires <= fireCount && current.enabled) {
            throw new Error("Run limit must exceed the number of previous runs");
        }
        const next = changed ? nextTime(kind, expr, now, patch.startAt, window) : current.nextFireAt;
        return {
            ...current, kind, expr, window, maxFires, fireCount,
            nextFireAt: next,
            lastFiredAt: changed ? null : current.lastFiredAt,
            action: patch.action ?? current.action,
            message: patch.message ?? current.message,
            channelSessionId: sessionId(input.channelSessionId ?? current.channelSessionId),
        };
    }

    complete(id: number): Promise<AgendaItem | null> { return this.stop(id, AgendaStatus.Done); }
    cancel(id: number): Promise<AgendaItem | null> { return this.stop(id, AgendaStatus.Cancelled); }
    pause(id: number): Promise<AgendaItem | null> { return this.stop(id); }

    private async stop(id: number, status?: AgendaStatus.Done | AgendaStatus.Cancelled): Promise<AgendaItem | null> {
        return this.store.runExclusive(async () => {
            const item = await this.store.findItem(id);
            if (!item || item.status !== AgendaStatus.Pending) return item;
            const now = Date.now();
            const updated = await this.store.updateItem(id, {
                status: status ?? item.status,
                doneAt: status === AgendaStatus.Done ? now : null,
                updatedAt: now,
                schedule: { ...item.schedule, enabled: false, nextFireAt: status ? null : item.schedule.nextFireAt },
            });
            this.engine.cancel(id);
            return updated;
        });
    }

    async resume(id: number): Promise<AgendaItem | null> {
        return this.store.runExclusive(async () => {
            const item = await this.store.findItem(id);
            if (!item) return null;
            if (!isAgendaTriggerKind(item.schedule.kind)) throw new Error("Unsupported schedule kind");
            if (item.status === AgendaStatus.Pending && item.schedule.enabled) return item;
            const now = Date.now();
            const schedule = item.schedule;
            const nextFireAt = schedule.nextFireAt != null && schedule.nextFireAt > now
                ? schedule.nextFireAt : nextTime(schedule.kind, schedule.expr, now, undefined, schedule.window);
            const exhausted = schedule.maxFires > 0 && schedule.fireCount >= schedule.maxFires;
            const updated = await this.store.updateItem(id, {
                status: AgendaStatus.Pending, updatedAt: now, doneAt: null,
                schedule: { ...schedule, enabled: true, nextFireAt, fireCount: exhausted ? 0 : schedule.fireCount },
            });
            await this.engine.reload(id);
            return updated;
        });
    }

    async delete(id: number): Promise<AgendaItem | null> {
        return this.store.runExclusive(async () => {
            const item = await this.store.deleteItem(id);
            this.engine.cancel(id);
            return item;
        });
    }

    async formatForLLM(filter?: AgendaListFilter): Promise<string> {
        return formatAgendaListXml(await this.list(filter), AgendaRenderMode.Compact);
    }

    async formatDetailForLLM(id: number, opts?: { fires?: boolean }): Promise<string> {
        const item = await this.store.findItem(id);
        if (!item) return `Agenda #${id} not found.`;
        const fires = opts?.fires ? await this.store.listTriggerFires(id, DETAIL_FIRES_LIMIT) : undefined;
        return formatAgendaXml(item, AgendaRenderMode.Detail, fires);
    }

    extractFromConversation(messages: ChatMessage[], channelSessionId: number): void {
        if (!this.extractor || messages.length === 0) return;
        try {
            this.store.syncQueue.pushPendingMessages(channelSessionId, messages, Date.now());
            this.processPending();
        } catch (error) {
            this.logger?.warn(`[日程:${this.name}] 会话同步入队失败：${formatError(error)}`);
        }
    }

    listPending(limit = DEFAULT_PENDING_JOB_LIMIT): PendingAgendaJobRow[] {
        return this.store.syncQueue.listPendingJobs(limit);
    }

    processPending(): void {
        if (this.extractor && !this.processing) void this.drainQueue(this.extractor);
    }

    private async drainQueue(extractor: IAgendaExtractor): Promise<void> {
        this.processing = true;
        this.incRef();
        const releaseActivity = runtimeActivity.retain();
        const queue = this.store.syncQueue;
        try {
            let job: PendingAgendaJobRow | null;
            while ((job = queue.popPendingJob())) {
                try {
                    await this.applyExtraction(extractor, job);
                    queue.deletePendingJob(job.id);
                } catch (error) {
                    const message = formatError(error);
                    queue.markPendingJobFailed(job.id, message, Date.now());
                    this.logger?.warn(`[日程:${this.name}] 会话同步任务 #${job.id} 失败：${message}`);
                }
            }
        } catch (error) {
            this.logger?.warn(`[日程:${this.name}] 会话同步队列处理失败：${formatError(error)}`);
        } finally {
            this.processing = false;
            releaseActivity();
            this.release();
        }
    }

    private async applyExtraction(extractor: IAgendaExtractor, job: PendingAgendaJobRow): Promise<void> {
        const snapshot = await this.store.listItems();
        const existing = AgendaService.filterAndSort(snapshot);
        for (const action of await extractor.extract(job.messages, existing)) {
            switch (action.type) {
                case AgendaActionType.Create:
                    await this.create({ ...action.args, source: AgendaSource.Sync, channelSessionId: job.channelSessionId });
                    break;
                case AgendaActionType.Edit:
                    await this.store.runExclusive(async () => {
                        const item = await this.store.findItem(action.id);
                        if (item?.status === AgendaStatus.Pending) await this.update(action.id, action.patch);
                    });
                    break;
                case AgendaActionType.Delete:
                    if (existing.some(item => item.id === action.id)) await this.deletePendingItems(job.id, [action.id]);
                    break;
                case AgendaActionType.DeleteAllPending: {
                    const ids = snapshot
                        .filter(item => item.status === AgendaStatus.Pending && item.createdAt <= job.createdAt)
                        .map(item => item.id);
                    await this.deletePendingItems(job.id, ids);
                    break;
                }
            }
        }
    }

    private async deletePendingItems(jobId: number, ids: number[]): Promise<void> {
        const deleted = await this.store.runExclusive(async () => {
            let count = 0;
            for (const id of ids) {
                const item = await this.store.findItem(id);
                if (item?.status === AgendaStatus.Pending && await this.delete(id)) count++;
            }
            return count;
        });
        this.logger?.info(`[日程:${this.name}] 会话同步任务 #${jobId} 删除了 ${deleted} 条待办事项`);
    }
}
