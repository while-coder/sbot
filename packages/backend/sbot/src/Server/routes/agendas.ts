import express from 'express';
import {
    AgendaPriority,
    AgendaService,
    AgendaSource,
    AgendaStatus,
    type IAgendaService,
    type AgendaListFilter,
    type AgendaItem,
    type AgendaUpdatePatch,
} from 'agent.agenda';
import { agendaServicePool, agendaStorePool, agendaTriggerEnginePool } from '../../Agenda';
import { config } from '../../Core/Config';
import { api, throwBad } from '../../utils';
import type { RouteContext } from './types';

function num(v: unknown): number | undefined {
    if (v == null || v === '') return undefined;
    const n = Number(v);
    return Number.isInteger(n) ? n : undefined;
}

function requireItemId(value: unknown): number {
    const id = num(value);
    if (id === undefined || id <= 0) throwBad('Invalid id');
    return id;
}

function requireAgendaId(value: unknown): string {
    if (value == null) throwBad('Missing agendaId');
    const s = String(value).trim();
    if (!s) throwBad('Missing agendaId');
    if (!config.getAgendaProfile(s)) throwBad(`Unknown agendaId: ${s}`);
    return s;
}

/**
 * 包一层 acquire / release，管理员路径每次调用单独配对，避免 service 长生命周期持有。
 * 与 AgentRunner 共享同一 pool 单例 —— 同 agendaId 下两个调用方拿到的是同一个 service。
 */
async function withAgendaService<T>(agendaId: string, fn: (service: IAgendaService) => Promise<T> | T): Promise<T> {
    const service = await agendaServicePool.acquire(agendaId);
    try {
        return await fn(service);
    } finally {
        service.release();
    }
}

export class AgendaRoutes {
    register(app: express.Application, _ctx: RouteContext): void {
        // 列出某个 agenda 模板下的所有 items；不传 agendaId 则跨所有模板聚合
        // 返回项里附 agendaId，便于前端按模板分组/操作
        app.get('/api/agendas', api(async req => {
            const filter = this.parseFilter(req.query);
            const agendaIdRaw = req.query.agendaId;
            if (agendaIdRaw != null && String(agendaIdRaw).trim()) {
                const agendaId = requireAgendaId(agendaIdRaw);
                return withAgendaService(agendaId, async service => {
                    const items = await service.list(filter);
                    return items.map(item => ({ ...item, agendaId }));
                });
            }
            const all = await agendaStorePool.listItemsAcross(agendaStorePool.listAllAgendaIds());
            const grouped = new Map<string, typeof all[number]['record'][]>();
            for (const { agendaId, record } of all) {
                if (!grouped.has(agendaId)) grouped.set(agendaId, []);
                grouped.get(agendaId)!.push(record);
            }
            const items: Array<AgendaItem & { agendaId: string }> = [];
            for (const [agendaId, records] of grouped) {
                for (const item of AgendaService.buildList(records, filter)) {
                    items.push({ ...item, agendaId });
                }
            }
            return items;
        }));

        // 查看某个 agenda 模板最近的后台同步任务。只返回排障元数据，
        // 不把任务中保存的完整对话快照暴露给管理端。
        app.get('/api/agendas/jobs', api(req => {
            const agendaId = requireAgendaId(req.query.agendaId);
            const limit = Math.max(1, Math.min(num(req.query.limit) ?? 50, 200));
            const jobs = agendaServicePool.listPendingJobs(agendaId, limit).map(job => ({
                id: job.id,
                channelSessionId: job.channelSessionId,
                messageCount: job.messages.length,
                status: job.status,
                attemptCount: job.attemptCount,
                errorMessage: job.errorMessage,
                createdAt: job.createdAt,
                updatedAt: job.updatedAt,
            }));
            return { agendaId, jobs };
        }));

        app.post('/api/agendas', api(async req => {
            const body = req.body || {};
            const agendaId = requireAgendaId(body.agendaId);
            if (!body.schedule || typeof body.schedule !== 'object' || Array.isArray(body.schedule)) {
                throwBad('A schedule is required');
            }
            const channelSessionId = num(body.channelSessionId) ?? 0;
            return withAgendaService(agendaId, service => service.create({
                content: String(body.content ?? ''),
                priority: body.priority,
                schedule: body.schedule,
                source: AgendaSource.User,
                dueAt: body.dueAt,
                channelSessionId,
            }));
        }));

        app.patch('/api/agendas/:id', api(async req => {
            const id = requireItemId(req.params.id);
            const body = req.body || {};
            const agendaId = requireAgendaId(body.agendaId ?? req.query.agendaId);
            const patch: AgendaUpdatePatch = {};
            if (body.content !== undefined) patch.content = body.content;
            if (body.priority !== undefined) patch.priority = body.priority;
            if (body.dueAt !== undefined) patch.dueAt = body.dueAt;
            if (body.schedule !== undefined) {
                if (!body.schedule || typeof body.schedule !== 'object' || Array.isArray(body.schedule)) {
                    throwBad('Schedule must be an object');
                }
                patch.schedule = body.schedule;
            }
            return withAgendaService(agendaId, async service => {
                const updated = await service.update(id, patch);
                if (!updated) throwBad('Agenda item not found');
                return updated;
            });
        }));

        app.post('/api/agendas/:id/complete', api(req => this.applyItemAction(req, 'complete')));
        app.post('/api/agendas/:id/cancel', api(req => this.applyItemAction(req, 'cancel')));
        app.post('/api/agendas/:id/pause', api(req => this.applyItemAction(req, 'pause')));
        app.post('/api/agendas/:id/resume', api(req => this.applyItemAction(req, 'resume')));

        app.get('/api/agendas/:id/fires', api(req => {
            const id = requireItemId(req.params.id);
            const agendaId = requireAgendaId(req.query.agendaId);
            return agendaStorePool.get(agendaId).listTriggerFires(id, num(req.query.limit));
        }));

        app.post('/api/agendas/:id/fire', api(async req => {
            const id = requireItemId(req.params.id);
            const agendaId = requireAgendaId(req.body?.agendaId ?? req.query.agendaId);
            if (!config.getAgendaProfile(agendaId)?.enabled) throwBad('Agenda profile is disabled');
            const result = await agendaTriggerEnginePool.get(agendaId).fireManual(id);
            return { id, ...result };
        }));

        app.delete('/api/agendas/:id', api(async req => {
            const id = requireItemId(req.params.id);
            const agendaId = requireAgendaId(req.body?.agendaId ?? req.query.agendaId);
            return withAgendaService(agendaId, async service => {
                const deleted = await service.delete(id);
                if (!deleted) throwBad('Agenda item not found');
                return { id };
            });
        }));
    }

    private parseFilter(query: any): AgendaListFilter {
        const status = this.parseStatus(query.status);
        const filter: AgendaListFilter = { status };
        if (query.enabled === 'true' || query.enabled === 'false') filter.enabled = query.enabled === 'true';
        if (query.priority && Object.values(AgendaPriority).includes(query.priority)) filter.priority = query.priority as AgendaPriority;
        const limit = num(query.limit);
        if (limit && limit > 0) filter.limit = limit;
        return filter;
    }

    private parseStatus(value: any): AgendaListFilter['status'] {
        if (value && [...Object.values(AgendaStatus), 'all'].includes(value)) return value as AgendaListFilter['status'];
        return 'all';
    }

    private async applyItemAction(req: express.Request, action: 'complete' | 'cancel' | 'pause' | 'resume') {
        const id = requireItemId(req.params.id);
        const agendaId = requireAgendaId(req.body?.agendaId ?? req.query.agendaId);
        return withAgendaService(agendaId, async service => {
            const item = await service[action](id);
            if (!item) throwBad('Agenda item not found');
            return item;
        });
    }
}

export const agendaRoutes = new AgendaRoutes();
