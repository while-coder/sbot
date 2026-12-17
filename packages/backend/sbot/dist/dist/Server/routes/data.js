"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dataRoutes = exports.DataRoutes = void 0;
const scorpio_ai_1 = require("scorpio.ai");
const scorpio_saver_1 = require("scorpio.saver");
const Config_1 = require("../../Core/Config");
const SaverPool_1 = require("../../Agent/SaverPool");
const Database_1 = require("../../Core/Database");
const ChannelDataService_1 = require("../../Session/ChannelDataService");
const shared_1 = require("@sbot/shared");
const utils_1 = require("../../utils");
class DataRoutes {
    formatMessages(items) {
        return Promise.all(items.map(async ({ id, message: { content, role, tool_calls, tool_call_id, name, status }, createdAt, thinkId, taskId, kind }) => ({
            id,
            message: { role, content: await (0, scorpio_ai_1.displayMessageAttachments)(content), tool_calls, tool_call_id, name, status },
            createdAt,
            thinkId,
            taskId,
            kind,
        })));
    }
    /** 通过 SaverPool 复用同 dbPath 实例 */
    async withSaver(saverId, threadId, fn) {
        const handle = await SaverPool_1.SaverPool.getInstance().acquire(saverId, threadId);
        try {
            return await fn(handle.saver);
        }
        finally {
            await handle.release();
        }
    }
    async resolveSessionSaver(row) {
        const profile = await ChannelDataService_1.channelDataService.getProfile(row.profileId);
        if (!profile)
            (0, utils_1.throwBad)(`Session id=${row.id} has no associated profile`);
        const saverId = profile?.saver || Config_1.config.getChannel(row.channelId)?.saver;
        if (!saverId)
            (0, utils_1.throwBad)(`Session id=${row.id} has no saver configured`);
        const threadId = String(profile.id);
        return { saverId: saverId, threadId };
    }
    async getSessionRowByPk(id) {
        const row = await ChannelDataService_1.channelDataService.getSession(id);
        if (!row) {
            const e = new Error(`channel_session id=${id} not found`);
            e.status = 404;
            throw e;
        }
        return row;
    }
    async getWebSessionRowByProfileId(id) {
        const profileId = Number(id);
        if (!Number.isInteger(profileId) || profileId <= 0) {
            const e = new Error(`Invalid profileId "${id}"`);
            e.status = 400;
            throw e;
        }
        const row = await Database_1.database.findOne(Database_1.database.channelSession, { where: { channelId: shared_1.WEB_CHANNEL_ID, profileId } });
        if (!row) {
            const e = new Error(`Profile "${id}" is not bound to a web session`);
            e.status = 404;
            throw e;
        }
        return row;
    }
    /** 返回 saver 线程的定位信息（saverId/threadId/存储文件路径），供前端查找原始文件 */
    async getSaverInfo(saverId, threadId) {
        const saverConfig = Config_1.config.getSaver(saverId);
        const provider = scorpio_saver_1.saverProviderRegistry.get(saverConfig?.type ?? '');
        const storagePath = provider?.fileExtension
            ? Config_1.config.getSaverDBPath(saverId, threadId, provider.fileExtension)
            : undefined;
        return { saverId, saverType: saverConfig?.type, threadId, storagePath };
    }
    /** 注册 history+thinks+tasks 三件套到给定 basePath 下 */
    registerSaverThreadRoutes(app, basePath, resolve) {
        app.get(`${basePath}/history`, (0, utils_1.api)(async (req) => {
            const { saverId, threadId } = await resolve(req);
            return this.withSaver(saverId, threadId, async (s) => this.formatMessages(await s.getAllMessages(true)));
        }));
        app.delete(`${basePath}/history`, (0, utils_1.api)(async (req) => {
            const { saverId, threadId } = await resolve(req);
            await this.withSaver(saverId, threadId, s => s.clearMessages());
        }));
        app.get(`${basePath}/thinks/:thinkId`, (0, utils_1.api)(async (req) => {
            const { saverId, threadId } = await resolve(req);
            return this.withSaver(saverId, threadId, async (s) => this.formatMessages(await s.getThink(req.params.thinkId)));
        }));
        app.get(`${basePath}/tasks/:taskId`, (0, utils_1.api)(async (req) => {
            const { saverId, threadId } = await resolve(req);
            const taskId = req.params.taskId;
            const includeAll = req.query.includeAll === '1' || req.query.includeAll === 'true';
            return this.withSaver(saverId, threadId, async (s) => this.formatMessages(await s.getTaskMessages(taskId, includeAll)));
        }));
    }
    register(app, _ctx) {
        // ── Savers / Threads ──
        app.get('/api/savers/:saverId/threads', (0, utils_1.api)(async (req) => (0, scorpio_ai_1.listThreadIds)(Config_1.config.getSaverDir(req.params.saverId), ".db", ".json")));
        this.registerSaverThreadRoutes(app, '/api/savers/:saverId/threads/:threadId', req => ({
            saverId: req.params.saverId,
            threadId: req.params.threadId,
        }));
        app.get('/api/savers/:saverId/threads/:threadId/info', (0, utils_1.api)(async (req) => this.getSaverInfo(req.params.saverId, req.params.threadId)));
        // channel_session 的 dbId → saverId/threadId 解析入口；解析后前端统一走上面的 saver 线程接口
        app.get('/api/channel-sessions/:id/saver-info', (0, utils_1.api)(async (req) => {
            const { saverId, threadId } = await this.resolveSessionSaver(await this.getSessionRowByPk(req.params.id));
            return this.getSaverInfo(saverId, threadId);
        }));
        this.registerSaverThreadRoutes(app, '/api/profiles/:profileId', async (req) => await this.resolveSessionSaver(await this.getWebSessionRowByProfileId(req.params.profileId)));
    }
}
exports.DataRoutes = DataRoutes;
exports.dataRoutes = new DataRoutes();
