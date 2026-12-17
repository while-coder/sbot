"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.agendaRoutes = exports.AgendaRoutes = void 0;
const agent_agenda_1 = require("agent.agenda");
const Agenda_1 = require("../../Agenda");
const Config_1 = require("../../Core/Config");
const utils_1 = require("../../utils");
function num(v) {
    if (v == null || v === '')
        return undefined;
    const n = Number(v);
    return Number.isInteger(n) ? n : undefined;
}
function requireItemId(value) {
    const id = num(value);
    if (id === undefined || id <= 0)
        (0, utils_1.throwBad)('Invalid id');
    return id;
}
function requireAgendaId(value) {
    if (value == null)
        (0, utils_1.throwBad)('Missing agendaId');
    const s = String(value).trim();
    if (!s)
        (0, utils_1.throwBad)('Missing agendaId');
    if (!Config_1.config.getAgendaProfile(s))
        (0, utils_1.throwBad)(`Unknown agendaId: ${s}`);
    return s;
}
/**
 * 包一层 acquire / release，管理员路径每次调用单独配对，避免 service 长生命周期持有。
 * 与 AgentRunner 共享同一 pool 单例 —— 同 agendaId 下两个调用方拿到的是同一个 service。
 */
async function withAgendaService(agendaId, fn) {
    const service = await Agenda_1.agendaServicePool.acquire(agendaId);
    try {
        return await fn(service);
    }
    finally {
        service.release();
    }
}
class AgendaRoutes {
    register(app, _ctx) {
        // 列出某个 agenda 模板下的所有 items；不传 agendaId 则跨所有模板聚合
        // 返回项里附 agendaId，便于前端按模板分组/操作
        app.get('/api/agendas', (0, utils_1.api)(async (req) => {
            const filter = this.parseFilter(req.query);
            const agendaIdRaw = req.query.agendaId;
            if (agendaIdRaw != null && String(agendaIdRaw).trim()) {
                const agendaId = requireAgendaId(agendaIdRaw);
                return withAgendaService(agendaId, async (service) => {
                    const items = await service.list(filter);
                    return items.map(item => ({ ...item, agendaId }));
                });
            }
            const all = await Agenda_1.agendaStorePool.listItemsAcross(Agenda_1.agendaStorePool.listAllAgendaIds());
            const grouped = new Map();
            for (const { agendaId, record } of all) {
                if (!grouped.has(agendaId))
                    grouped.set(agendaId, []);
                grouped.get(agendaId).push(record);
            }
            const items = [];
            for (const [agendaId, records] of grouped) {
                for (const item of agent_agenda_1.AgendaService.buildList(records, filter)) {
                    items.push({ ...item, agendaId });
                }
            }
            return items;
        }));
        // 查看某个 agenda 模板最近的后台同步任务。只返回排障元数据，
        // 不把任务中保存的完整对话快照暴露给管理端。
        app.get('/api/agendas/jobs', (0, utils_1.api)(req => {
            const agendaId = requireAgendaId(req.query.agendaId);
            const limit = Math.max(1, Math.min(num(req.query.limit) ?? 50, 200));
            const jobs = Agenda_1.agendaServicePool.listPendingJobs(agendaId, limit).map(job => ({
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
        app.post('/api/agendas', (0, utils_1.api)(async (req) => {
            const body = req.body || {};
            const agendaId = requireAgendaId(body.agendaId);
            if (!body.schedule || typeof body.schedule !== 'object' || Array.isArray(body.schedule)) {
                (0, utils_1.throwBad)('A schedule is required');
            }
            const channelSessionId = num(body.channelSessionId) ?? 0;
            return withAgendaService(agendaId, service => service.create({
                content: String(body.content ?? ''),
                priority: body.priority,
                schedule: body.schedule,
                source: agent_agenda_1.AgendaSource.User,
                dueAt: body.dueAt,
                channelSessionId,
            }));
        }));
        app.patch('/api/agendas/:id', (0, utils_1.api)(async (req) => {
            const id = requireItemId(req.params.id);
            const body = req.body || {};
            const agendaId = requireAgendaId(body.agendaId ?? req.query.agendaId);
            const patch = {};
            if (body.content !== undefined)
                patch.content = body.content;
            if (body.priority !== undefined)
                patch.priority = body.priority;
            if (body.dueAt !== undefined)
                patch.dueAt = body.dueAt;
            if (body.schedule !== undefined) {
                if (!body.schedule || typeof body.schedule !== 'object' || Array.isArray(body.schedule)) {
                    (0, utils_1.throwBad)('Schedule must be an object');
                }
                patch.schedule = body.schedule;
            }
            return withAgendaService(agendaId, async (service) => {
                const updated = await service.update(id, patch);
                if (!updated)
                    (0, utils_1.throwBad)('Agenda item not found');
                return updated;
            });
        }));
        app.post('/api/agendas/:id/complete', (0, utils_1.api)(req => this.applyItemAction(req, 'complete')));
        app.post('/api/agendas/:id/cancel', (0, utils_1.api)(req => this.applyItemAction(req, 'cancel')));
        app.post('/api/agendas/:id/pause', (0, utils_1.api)(req => this.applyItemAction(req, 'pause')));
        app.post('/api/agendas/:id/resume', (0, utils_1.api)(req => this.applyItemAction(req, 'resume')));
        app.get('/api/agendas/:id/fires', (0, utils_1.api)(req => {
            const id = requireItemId(req.params.id);
            const agendaId = requireAgendaId(req.query.agendaId);
            return Agenda_1.agendaStorePool.get(agendaId).listTriggerFires(id, num(req.query.limit));
        }));
        app.post('/api/agendas/:id/fire', (0, utils_1.api)(async (req) => {
            const id = requireItemId(req.params.id);
            const agendaId = requireAgendaId(req.body?.agendaId ?? req.query.agendaId);
            if (!Config_1.config.getAgendaProfile(agendaId)?.enabled)
                (0, utils_1.throwBad)('Agenda profile is disabled');
            const result = await Agenda_1.agendaTriggerEnginePool.get(agendaId).fireManual(id);
            return { id, ...result };
        }));
        app.delete('/api/agendas/:id', (0, utils_1.api)(async (req) => {
            const id = requireItemId(req.params.id);
            const agendaId = requireAgendaId(req.body?.agendaId ?? req.query.agendaId);
            return withAgendaService(agendaId, async (service) => {
                const deleted = await service.delete(id);
                if (!deleted)
                    (0, utils_1.throwBad)('Agenda item not found');
                return { id };
            });
        }));
    }
    parseFilter(query) {
        const status = this.parseStatus(query.status);
        const filter = { status };
        if (query.enabled === 'true' || query.enabled === 'false')
            filter.enabled = query.enabled === 'true';
        if (query.priority && Object.values(agent_agenda_1.AgendaPriority).includes(query.priority))
            filter.priority = query.priority;
        const limit = num(query.limit);
        if (limit && limit > 0)
            filter.limit = limit;
        return filter;
    }
    parseStatus(value) {
        if (value && [...Object.values(agent_agenda_1.AgendaStatus), 'all'].includes(value))
            return value;
        return 'all';
    }
    async applyItemAction(req, action) {
        const id = requireItemId(req.params.id);
        const agendaId = requireAgendaId(req.body?.agendaId ?? req.query.agendaId);
        return withAgendaService(agendaId, async (service) => {
            const item = await service[action](id);
            if (!item)
                (0, utils_1.throwBad)('Agenda item not found');
            return item;
        });
    }
}
exports.AgendaRoutes = AgendaRoutes;
exports.agendaRoutes = new AgendaRoutes();
