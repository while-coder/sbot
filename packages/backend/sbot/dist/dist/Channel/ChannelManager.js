"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.channelManager = exports.ChannelManager = void 0;
const channel_base_1 = require("channel.base");
const Database_1 = require("../Core/Database");
const scorpio_ai_1 = require("scorpio.ai");
const sequelize_1 = require("sequelize");
const SessionManager_1 = require("../Session/SessionManager");
const ChannelDataService_1 = require("../Session/ChannelDataService");
const LoggerService_1 = require("../Core/LoggerService");
const Config_1 = require("../Core/Config");
const shared_1 = require("@sbot/shared");
const PluginLoader_1 = require("./PluginLoader");
const ChannelPluginRegistry_1 = require("./ChannelPluginRegistry");
const logger = LoggerService_1.LoggerService.getLogger("ChannelManager.ts");
// ── 事件去重 ──────────────────────────────────────────────────────────────────
const HourMilliseconds = 1000 * 60 * 60;
const CheckInterval = HourMilliseconds;
const ExpireTime = HourMilliseconds * 24 * 3;
let checkTime = 0;
async function filterEvent(eventId) {
    const now = scorpio_ai_1.TimeUtils.now();
    if (now >= checkTime) {
        checkTime = now + CheckInterval;
        await Database_1.database.destroy(Database_1.database.message, { where: { expireTime: { [sequelize_1.Op.lt]: now } } });
    }
    if ((await Database_1.database.count(Database_1.database.message, { where: { id: eventId } })) > 0)
        return false;
    await Database_1.database.create(Database_1.database.message, { id: eventId, expireTime: now + ExpireTime });
    return true;
}
// ── DB 辅助函数 ───────────────────────────────────────────────────────────────
function hasChanged(row, data) {
    return Object.keys(data).some(k => row[k] !== data[k]);
}
/** 解析 channel_session.metadata（JSON 字符串）；空串或非法 JSON 返回 {}。 */
function parseSessionMetadata(raw) {
    if (!raw)
        return {};
    try {
        const v = JSON.parse(raw);
        return v && typeof v === 'object' ? v : {};
    }
    catch {
        return {};
    }
}
async function doInitSession(channelId, ctx) {
    const { userId, userOpenId, userName, userInfo, sessionId, sessionName, userAvatar, sessionAvatar, metadata } = ctx;
    const userData = { userName, userInfo };
    if (userOpenId !== undefined)
        userData.openId = userOpenId;
    if (userAvatar !== undefined)
        userData.avatar = userAvatar;
    const [dbUser, userCreated] = await Database_1.database.findOrCreate(Database_1.database.channelUser, {
        where: { channelId, userId },
        defaults: userData,
    });
    if (!userCreated && hasChanged(dbUser, userData)) {
        await Database_1.database.update(Database_1.database.channelUser, userData, { where: { channelId, userId } });
    }
    const { session: dbSession } = await ChannelDataService_1.channelDataService.ensureSession(channelId, sessionId, {
        autoSessionName: sessionName ?? null,
        sessionAvatar,
        metadata,
    });
    return { dbUserId: dbUser.id, dbSessionId: dbSession.id };
}
class ChannelManager {
    pluginLoader = new PluginLoader_1.PluginLoader();
    services = new Map();
    async init() {
        await this.pluginLoader.loadAll();
        const channels = Object.entries(Config_1.config.settings.channels || {});
        if (channels.length === 0) {
            logger.info("No channel configuration, skipping startup");
            return;
        }
        let started = 0;
        for (const [channelId] of channels) {
            if (await this.startChannel(channelId))
                started++;
        }
        logger.info(`ChannelManager initialized, started ${started} channel(s)`);
    }
    async startChannel(channelId) {
        const channel = Config_1.config.getChannel(channelId);
        if (!channel)
            return false;
        if (channel.type === shared_1.WEB_CHANNEL_TYPE)
            return false;
        const plugin = ChannelPluginRegistry_1.channelPluginRegistry.get(channel.type);
        if (!plugin) {
            logger.warn(`Unknown channel type [${channel.type}], skipping channel [${channel.name || channelId}]`);
            return false;
        }
        const name = channel.name ? `${channel.name} (${channelId})` : channelId;
        const label = `[${name}] (${plugin.type})`;
        // 为每个 channel 实例提供独立前缀的 logger，避免多实例日志混淆（含注入 larkClient 等渠道 SDK 的日志）
        const pluginLogger = new LoggerService_1.PrefixedLogger(logger, name);
        try {
            const ctx = {
                config: channel.config ?? {},
                logger: pluginLogger,
                filterEvent,
                initSession: async (initCtx) => {
                    const { dbUserId, dbSessionId } = await doInitSession(channelId, initCtx);
                    return { channelId, userId: initCtx.userId, sessionId: initCtx.sessionId, dbUserId, dbSessionId };
                },
                loadSessionMetadata: async () => {
                    const rows = await Database_1.database.findAll(Database_1.database.channelSession, { where: { channelId } });
                    const result = {};
                    for (const r of rows)
                        result[r.sessionId] = parseSessionMetadata(r.metadata);
                    return result;
                },
                onReceiveMessage: async (session, query, args) => SessionManager_1.sessionManager.onReceiveChannelMessage(query, { ...args, channelType: plugin.type, channelId, dbSessionId: session.dbSessionId }),
                onTriggerAction: async (session, args) => SessionManager_1.sessionManager.onTriggerChannelAction(session.dbSessionId, args),
            };
            const service = await plugin.init(ctx);
            if (service) {
                this.services.set(channelId, service);
                logger.info(`Channel ${label} started successfully`);
                return true;
            }
            logger.warn(`Channel ${label} init returned nothing, skipped`);
            return false;
        }
        catch (e) {
            logger.error(`Channel ${label} failed to start: ${e.message}\n${e.stack}`);
            return false;
        }
    }
    stopChannel(channelId) {
        const service = this.services.get(channelId);
        if (!service)
            return;
        const channel = Config_1.config.getChannel(channelId);
        const name = channel?.name ? `${channel.name} (${channelId})` : channelId;
        const label = `[${name}] (${channel?.type})`;
        try {
            service.dispose?.();
            this.services.delete(channelId);
            logger.info(`Channel ${label} disposed`);
        }
        catch (e) {
            logger.error(`Channel ${label} failed to dispose: ${e}`);
        }
    }
    getPlugin(type) {
        return ChannelPluginRegistry_1.channelPluginRegistry.get(type);
    }
    getPluginList() {
        const list = [
            { type: shared_1.WEB_CHANNEL_TYPE, label: 'Web', configSchema: {}, builtin: true, tools: [{ name: channel_base_1.ASK_TOOL_NAME, label: 'Ask the user' }] },
        ];
        for (const p of ChannelPluginRegistry_1.channelPluginRegistry.list()) {
            list.push({ type: p.type, label: p.label, configSchema: p.configSchema, builtin: false, tools: p.tools });
        }
        return list;
    }
    async dispose() {
        for (const [channelId] of this.services) {
            this.stopChannel(channelId);
        }
    }
    async reload() {
        await this.dispose();
        await this.init();
        logger.info("ChannelManager reload completed");
    }
    async reloadChannel(channelId) {
        if (channelId === shared_1.WEB_CHANNEL_ID) {
            logger.debug("Built-in web channel reload skipped");
            return;
        }
        this.stopChannel(channelId);
        await this.startChannel(channelId);
    }
    getChannel(channelId) { return Config_1.config.getChannel(channelId); }
    getService(channelId) { return this.services.get(channelId); }
    /** 由内置 channel（WEB_CHANNEL_ID）等不走 plugin 路径的 service 主动注册。dispose 时统一回收。 */
    registerService(channelId, service) {
        this.services.set(channelId, service);
    }
    async sendTextToSession(dbSessionId, text) {
        try {
            const row = await Database_1.database.findOne(Database_1.database.channelSession, { where: { id: dbSessionId } });
            if (!row)
                return { ok: false, error: `session not found: dbSessionId=${dbSessionId}` };
            const service = this.services.get(row.channelId);
            if (!service?.sendTextToSession)
                return { ok: false, error: `channel ${row.channelId} does not support sendTextToSession` };
            await service.sendTextToSession(row.sessionId, text);
            return { ok: true };
        }
        catch (e) {
            const error = (0, scorpio_ai_1.formatError)(e);
            logger.warn(`sendTextToSession(${dbSessionId}) failed: ${(0, scorpio_ai_1.formatError)(e, true)}`);
            return { ok: false, error };
        }
    }
    async sendFileToSession(dbSessionId, file, fileName) {
        try {
            const row = await Database_1.database.findOne(Database_1.database.channelSession, { where: { id: dbSessionId } });
            if (!row)
                return { ok: false, error: `session not found: dbSessionId=${dbSessionId}` };
            const service = this.services.get(row.channelId);
            if (!service?.sendFileToSession)
                return { ok: false, error: `channel ${row.channelId} does not support sendFileToSession` };
            await service.sendFileToSession(row.sessionId, file, fileName);
            return { ok: true };
        }
        catch (e) {
            const error = (0, scorpio_ai_1.formatError)(e);
            logger.warn(`sendFileToSession(${dbSessionId}) failed: ${(0, scorpio_ai_1.formatError)(e, true)}`);
            return { ok: false, error };
        }
    }
    async sendTextToUser(dbUserId, text) {
        try {
            const row = await Database_1.database.findOne(Database_1.database.channelUser, { where: { id: dbUserId } });
            if (!row)
                return { ok: false, error: `user not found: dbUserId=${dbUserId}` };
            const service = this.services.get(row.channelId);
            if (!service?.sendTextToUser)
                return { ok: false, error: `channel ${row.channelId} does not support sendTextToUser` };
            await service.sendTextToUser(row.userId, text);
            return { ok: true };
        }
        catch (e) {
            const error = (0, scorpio_ai_1.formatError)(e);
            logger.warn(`sendTextToUser(${dbUserId}) failed: ${(0, scorpio_ai_1.formatError)(e, true)}`);
            return { ok: false, error };
        }
    }
    async sendFileToUser(dbUserId, file, fileName) {
        try {
            const row = await Database_1.database.findOne(Database_1.database.channelUser, { where: { id: dbUserId } });
            if (!row)
                return { ok: false, error: `user not found: dbUserId=${dbUserId}` };
            const service = this.services.get(row.channelId);
            if (!service?.sendFileToUser)
                return { ok: false, error: `channel ${row.channelId} does not support sendFileToUser` };
            await service.sendFileToUser(row.userId, file, fileName);
            return { ok: true };
        }
        catch (e) {
            const error = (0, scorpio_ai_1.formatError)(e);
            logger.warn(`sendFileToUser(${dbUserId}) failed: ${(0, scorpio_ai_1.formatError)(e, true)}`);
            return { ok: false, error };
        }
    }
    /**
     * 返回某 channel 当前 service 的发送能力。未启动或类型未知返回空数组。
     */
    getChannelCapabilities(channelId) {
        const service = this.services.get(channelId);
        if (!service)
            return [];
        const caps = [];
        if (service.sendTextToSession)
            caps.push(channel_base_1.ChannelCapability.Text);
        if (service.sendFileToSession)
            caps.push(channel_base_1.ChannelCapability.File);
        if (service.sendTextToUser)
            caps.push(channel_base_1.ChannelCapability.TextUser);
        if (service.sendFileToUser)
            caps.push(channel_base_1.ChannelCapability.FileUser);
        return caps;
    }
    /** 运行时加载单个插件（按 kind 分发到对应注册表）。返回 channel 插件供调用方使用。 */
    async loadPlugin(moduleOrPath) {
        const plugin = this.pluginLoader.loadPlugin(moduleOrPath);
        return plugin && plugin.kind === "channel" ? plugin : undefined;
    }
}
exports.ChannelManager = ChannelManager;
exports.channelManager = new ChannelManager();
