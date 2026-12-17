"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.userRoutes = exports.UserRoutes = void 0;
const Config_1 = require("../../Core/Config");
const ChannelManager_1 = require("../../Channel/ChannelManager");
const ChannelDataService_1 = require("../../Session/ChannelDataService");
const utils_1 = require("../../utils");
class UserRoutes {
    /** 解析 plugin 类型：/api/channel-plugins/:type/... 走 type 参数；/api/channels/:id/... 反查已配置的 channel */
    resolvePlugin(req) {
        if (req.params.type) {
            return { type: req.params.type, channel: null };
        }
        const id = req.params.id;
        const channel = ChannelManager_1.channelManager.getChannel(id);
        if (!channel)
            (0, utils_1.throwBad)(`Channel "${id}" not found`);
        return { type: channel.type, channel };
    }
    qrCodeHandler() {
        return (0, utils_1.api)(async (req) => {
            const { type } = this.resolvePlugin(req);
            const key = req.params.key;
            const plugin = ChannelManager_1.channelManager.getPlugin(type);
            if (!plugin?.getQRCode)
                (0, utils_1.throwBad)(`Plugin "${type}" does not support QR code login`);
            return plugin.getQRCode(key, req.body);
        });
    }
    qrConfirmHandler() {
        return (0, utils_1.api)(async (req) => {
            const { type, channel } = this.resolvePlugin(req);
            const key = req.params.key;
            const plugin = ChannelManager_1.channelManager.getPlugin(type);
            if (!plugin?.awaitQRResult)
                (0, utils_1.throwBad)(`Plugin "${type}" does not support QR code login`);
            const credentials = await plugin.awaitQRResult(key);
            if (!credentials)
                return { status: "expired" };
            if (channel) {
                const id = req.params.id;
                const cfg = channel.config ?? {};
                cfg[key] = credentials;
                channel.config = cfg;
                Config_1.config.saveSettings();
                await ChannelManager_1.channelManager.reloadChannel(id);
            }
            return { status: "confirmed", credentials };
        });
    }
    register(app, _ctx) {
        app.get('/api/channel-plugins', (0, utils_1.api)(async () => {
            return ChannelManager_1.channelManager.getPluginList();
        }));
        app.get('/api/channel-users', (0, utils_1.api)(async (req) => {
            return ChannelDataService_1.channelDataService.listChannelUsers(req.query.channelId);
        }));
        app.delete('/api/channel-users/:id', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            await ChannelDataService_1.channelDataService.deleteChannelUser(id);
        }));
        app.get('/api/channel-sessions', (0, utils_1.api)(async (req) => {
            return ChannelDataService_1.channelDataService.listSessions(req.query.channelId);
        }));
        // session 编辑：只接收 sessionName / avatar / profileId；其他配置由 PUT /api/session-profiles/:id 单独修改
        app.put('/api/channel-sessions/:id', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            const { sessionName, avatar, profileId } = req.body;
            await ChannelDataService_1.channelDataService.updateSession(id, { sessionName, avatar, profileId });
        }));
        // 把当前 profile 配置复制成新 visible profile，session.profileId 切到新的
        // 原 auto profile 保留（autoForSessionId 仍指向当前 session）
        app.post('/api/channel-sessions/:id/clone-profile', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            const { name } = (req.body ?? {});
            return ChannelDataService_1.channelDataService.cloneProfileForSession(id, name);
        }));
        // 切回独立：session.profileId 指回 session 自己的 auto profile（clone-profile 时保留）
        app.post('/api/channel-sessions/:id/detach-profile', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            return ChannelDataService_1.channelDataService.detachToAutoProfile(id);
        }));
        app.get('/api/channel-sessions/:id/effective-config', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            const eff = await ChannelDataService_1.channelDataService.getEffective(id, true);
            if (!eff) {
                const e = new Error(`channel_session id=${id} not found`);
                e.status = 404;
                throw e;
            }
            return eff;
        }));
        app.delete('/api/channel-sessions/:id', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            await ChannelDataService_1.channelDataService.deleteSession(id);
        }));
        // ── Session Profiles（仅 visible，autoForSessionId == null） ──
        app.get('/api/session-profiles', (0, utils_1.api)(async () => {
            return ChannelDataService_1.channelDataService.listVisibleProfiles();
        }));
        app.get('/api/session-profiles/:id', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            const profile = await ChannelDataService_1.channelDataService.getVisibleProfileWithSessions(id);
            if (!profile) {
                const e = new Error(`SessionProfile id=${id} not found`);
                e.status = 404;
                throw e;
            }
            return profile;
        }));
        app.post('/api/session-profiles', (0, utils_1.api)(async (req) => {
            const { name } = req.body;
            if (!name)
                (0, utils_1.throwBad)('name is required');
            return ChannelDataService_1.channelDataService.createVisibleProfile(name);
        }));
        app.put('/api/session-profiles/:id', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            await ChannelDataService_1.channelDataService.updateProfile(id, req.body);
        }));
        app.delete('/api/session-profiles/:id', (0, utils_1.api)(async (req) => {
            const id = parseInt(req.params.id, 10);
            if (isNaN(id))
                (0, utils_1.throwBad)('Invalid id');
            await ChannelDataService_1.channelDataService.deleteVisibleProfile(id);
        }));
        // --- QR code login ---
        // Supports both /api/channel-plugins/:type/qrcode/:key (add flow)
        // and /api/channels/:id/qrcode/:key (edit flow, auto-persists)
        const qrCodeHandler = this.qrCodeHandler();
        const qrConfirmHandler = this.qrConfirmHandler();
        app.post('/api/channel-plugins/:type/qrcode/:key', qrCodeHandler);
        app.post('/api/channel-plugins/:type/qrcode/:key/confirm', qrConfirmHandler);
        app.post('/api/channels/:id/qrcode/:key', qrCodeHandler);
        app.post('/api/channels/:id/qrcode/:key/confirm', qrConfirmHandler);
    }
}
exports.UserRoutes = UserRoutes;
exports.userRoutes = new UserRoutes();
