"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionManager = exports.SbotSessionManager = void 0;
require("reflect-metadata");
const scorpio_ai_1 = require("scorpio.ai");
const channel_base_1 = require("channel.base");
const shared_1 = require("@sbot/shared");
const Config_1 = require("../Core/Config");
const ChannelDataService_1 = require("./ChannelDataService");
const utils_1 = require("../utils");
const ChannelManager_1 = require("../Channel/ChannelManager");
const createProcessAIHandler_1 = require("../Processing/createProcessAIHandler");
const SaverPool_1 = require("../Agent/SaverPool");
const MiddlewarePipeline_1 = require("../Middleware/MiddlewarePipeline");
const intentFilter_1 = require("../Middleware/intentFilter");
const BuiltInCommands_1 = require("./BuiltInCommands");
const Database_1 = require("../Core/Database");
const LoggerService_1 = require("../Core/LoggerService");
const PendingAsk_1 = require("../Processing/PendingAsk");
const processAIHandler = (0, createProcessAIHandler_1.createProcessAIHandler)();
// ── Per-session concrete class ──
class SbotSession extends channel_base_1.SessionService {
    manager;
    channel;
    channelId;
    activeSteering;
    queuedAsks = new Set();
    constructor(threadId, manager) {
        super(threadId, Config_1.config.getConfigPath(`profiles/${threadId}/settings.json`));
        this.manager = manager;
    }
    getChannel(args) {
        if (!this.channel || this.channelId !== args.channelId) {
            this.channel = this.manager.createChannel(args.channelType, this, args.channelId);
            this.channelId = args.channelId;
        }
        return this.channel;
    }
    async onProcessStart(query, args, messageType) {
        if (messageType === scorpio_ai_1.MessageType.AI && args.channelId === shared_1.WEB_CHANNEL_ID) {
            this.activeSteering = { dbSessionId: args.dbSessionId, startup: [] };
        }
        await this.getChannel(args).onProcessStart(query, args, messageType);
        const channelName = Config_1.config.getChannel(args.channelId)?.name;
        const sessionName = await (0, utils_1.getSessionName)(args.dbSessionId);
        return [args.channelType, channelName ?? args.channelId, sessionName].filter(Boolean).join('/');
    }
    async processAI(query, args) {
        const active = this.activeSteering;
        await this.getChannel(args).processAI(query, {
            ...args,
            registerSteering: (accept) => {
                if (!active)
                    return;
                active.waitingForAsk = false;
                active.accept = accept;
                for (const input of active.startup.splice(0)) {
                    if (!accept(input.query, input.onRejected))
                        input.onRejected();
                }
            },
            registerAskFollowUps: () => {
                if (!active)
                    return;
                active.waitingForAsk = true;
                for (const input of active.startup.splice(0)) {
                    void super.onReceiveMessage(input.query, input.args);
                }
            },
        });
    }
    handleFollowUp(query, args) {
        if (args.headless || args.channelId !== shared_1.WEB_CHANNEL_ID || !this.isProcessingQueue)
            return false;
        const onRejected = () => args.onSteeringRejected?.('该消息未发送。当前运行无法接收引导，请在运行结束后重发。');
        const active = this.activeSteering;
        if (active?.dbSessionId !== args.dbSessionId || (typeof query === 'string' && query.startsWith('/'))) {
            onRejected();
        }
        else if (active.waitingForAsk) {
            void super.onReceiveMessage(query, args);
        }
        else if (active.accept) {
            if (!active.accept(query, onRejected))
                onRejected();
        }
        else {
            active.startup.push({ query, args, onRejected });
        }
        return true;
    }
    async onReceiveMessage(query, args) {
        if (!this.handleFollowUp(query, args))
            await super.onReceiveMessage(query, args);
    }
    async onCommandResult(query, content, args) {
        if (args.dbSessionId != null) {
            try {
                const handle = await SaverPool_1.SaverPool.getInstance().acquireByDBSessionId(args.dbSessionId);
                try {
                    await handle.saver.pushMessage({ role: scorpio_ai_1.MessageRole.Human, content: query }, { kind: scorpio_ai_1.MessageKind.Command });
                    await handle.saver.pushMessage({ role: scorpio_ai_1.MessageRole.AI, content }, { kind: scorpio_ai_1.MessageKind.Command });
                }
                finally {
                    await handle.release();
                }
            }
            catch {
                // saver 未配置或解析失败，跳过持久化（与原行为一致）
            }
        }
        await this.getChannel(args).onChatMessage({ role: scorpio_ai_1.MessageRole.AI, content }, { ...args, messageKind: scorpio_ai_1.MessageKind.Command });
    }
    async onProcessEnd(query, args, messageType, error) {
        if (args.askSubmission)
            this.queuedAsks.delete(args.askSubmission.id);
        const active = this.activeSteering;
        this.activeSteering = undefined;
        for (const input of active?.startup ?? [])
            input.onRejected();
        await this.getChannel(args).onProcessEnd(query, args, messageType, error);
        if (args.onComplete) {
            args.onComplete(error);
        }
        if (this.messageQueue.length === 0) {
            this.manager.end(this.threadId);
        }
    }
    async getAllCommands() {
        return (0, BuiltInCommands_1.getBuiltInCommands)();
    }
    enqueueAsk(args) {
        const id = args.askSubmission?.id;
        if (!id || this.queuedAsks.has(id))
            return Promise.resolve();
        this.queuedAsks.add(id);
        return super.onReceiveMessage('', args);
    }
    actionHandler(route) {
        if (this.channel && this.channelId === route.channelId)
            return this.channel;
        return this.manager.createChannel(route.channelType, this, route.channelId);
    }
    async dismissPendingAsk(ask, route) {
        this.manager.cancelAskTimeout(ask.id);
        if (ask.dbSessionId === route.dbSessionId)
            await this.getChannel(route).dismissAsk(ask.id);
    }
    async resolveSessionConfig(args) {
        if (args?.dbSessionId == null)
            return undefined;
        return await ChannelDataService_1.channelDataService.getEffective(args.dbSessionId);
    }
}
function mergeMessageContents(items) {
    if (items.length === 1)
        return items[0].query;
    const parts = [];
    for (const { query } of items) {
        if (typeof query === 'string') {
            parts.push(query);
        }
        else {
            for (const part of query) {
                parts.push(part);
            }
        }
    }
    // 相邻纯文本合并
    const merged = [];
    for (const part of parts) {
        const prev = merged[merged.length - 1];
        if (typeof part === 'string') {
            if (typeof prev === 'string') {
                merged[merged.length - 1] = prev + '\n' + part;
            }
            else if (prev && typeof prev === 'object' && prev.type === 'text' && prev.text != null) {
                merged[merged.length - 1] = { ...prev, text: prev.text + '\n' + part };
            }
            else {
                merged.push(part);
            }
        }
        else if (part.type === 'text' && part.text != null) {
            if (typeof prev === 'string') {
                merged[merged.length - 1] = prev + '\n' + part.text;
            }
            else if (prev && typeof prev === 'object' && prev.type === 'text' && prev.text != null) {
                merged[merged.length - 1] = { ...prev, text: prev.text + '\n' + part.text };
            }
            else {
                merged.push(part);
            }
        }
        else {
            merged.push(part);
        }
    }
    if (merged.length === 1 && typeof merged[0] === 'string')
        return merged[0];
    return merged.map(p => typeof p === 'string' ? { type: 'text', text: p } : p);
}
// ── Session manager singleton ──
class SbotSessionManager extends channel_base_1.SessionManager {
    mergeBuffers = new Map();
    askTimers = new Map();
    messagePipeline = new MiddlewarePipeline_1.MiddlewarePipeline();
    constructor() {
        super();
        this.messagePipeline.use(intentFilter_1.intentFilterMiddleware);
    }
    createSession(threadId) {
        return new SbotSession(threadId, this);
    }
    createChannel(type, session, channelId) {
        const service = channelId ? ChannelManager_1.channelManager.getService(channelId) : undefined;
        if (!service) {
            throw new Error(`Channel service "${channelId}" not found`);
        }
        const sessionHandler = service.createSessionHandler(session);
        sessionHandler.setProcessAIHandler(processAIHandler);
        return sessionHandler;
    }
    // thread id 在每次消息进入时按 dbSessionId 现查一次 profile.id —— 用户切换 profile 后立即生效
    // session 一定先经 doInitSession / channelDataService.ensureSession 创建并建好 auto profile，所以 profileId > 0 由调用链保证
    async resolveThreadId(dbSessionId) {
        const session = await ChannelDataService_1.channelDataService.getSession(dbSessionId, true);
        return String(session.profileId);
    }
    // ── Channel entry points ──
    async onReceiveChannelMessage(query, args) {
        if (scorpio_ai_1.runtimeActivity.isStopping)
            return;
        args = { ...args, receivedAt: Date.now() };
        query = (0, scorpio_ai_1.trimContent)(query);
        if ((0, scorpio_ai_1.isEmptyContent)(query))
            return;
        const threadId = await this.resolveThreadId(args.dbSessionId);
        const active = this.getSession(threadId);
        if (active?.handleFollowUp(query, args))
            return;
        // 定时触发和命令消息跳过意图过滤和消息合并，直接透传
        if (args.headless || (typeof query === 'string' && query.trimStart().startsWith('/'))) {
            const session = this.getOrCreate(threadId);
            await session.onReceiveMessage(query, args);
            return;
        }
        // 消息合并：mergeWindow > 0 时，缓存消息并 debounce
        const channel = args.channelId ? Config_1.config.getChannel(args.channelId) : undefined;
        const mergeWindow = channel?.mergeWindow;
        if (mergeWindow && mergeWindow > 0) {
            const existing = this.mergeBuffers.get(threadId);
            if (existing) {
                clearTimeout(existing.timer);
                existing.items.push({ query, args });
            }
            else {
                this.mergeBuffers.set(threadId, { items: [{ query, args }], timer: null });
            }
            const entry = this.mergeBuffers.get(threadId);
            entry.timer = setTimeout(() => this.flushMergeBuffer(threadId), mergeWindow);
            return;
        }
        await this.dispatchToSession(threadId, query, args);
    }
    async flushMergeBuffer(threadId) {
        const entry = this.mergeBuffers.get(threadId);
        if (!entry)
            return;
        this.mergeBuffers.delete(threadId);
        const mergedQuery = mergeMessageContents(entry.items);
        const lastArgs = entry.items[entry.items.length - 1].args;
        await this.dispatchToSession(threadId, mergedQuery, lastArgs);
    }
    async dispatchToSession(threadId, query, args) {
        if (scorpio_ai_1.runtimeActivity.isStopping)
            return;
        const ctx = { query, args, threadId, filtered: false };
        await this.messagePipeline.execute(ctx, async (c) => {
            if (c.filtered)
                return;
            const session = this.getOrCreate(c.threadId);
            await session.onReceiveMessage(c.query, c.args);
        });
    }
    // ── Trigger action routing ──
    async getWebSessionStatus(threadId) {
        const active = this.getInfo(threadId);
        if (active?.pendingAsk || active?.pendingApproval)
            return active;
        const row = await Database_1.database.findOne(Database_1.database.channelSession, {
            where: { channelId: shared_1.WEB_CHANNEL_ID, profileId: threadId },
        });
        if (!row)
            return active;
        const effective = await ChannelDataService_1.channelDataService.getEffective(row.id, true);
        const { saver } = effective.resolved;
        if (!Config_1.config.getSaver(saver))
            return active;
        const handle = await SaverPool_1.SaverPool.getInstance().acquire(saver, threadId);
        try {
            const ask = await (0, PendingAsk_1.loadPendingAsk)(handle.saver);
            if (!ask || ask.dbSessionId !== row.id)
                return active;
            if (ask.result && active)
                return active;
            this.scheduleAskTimeout(ask, this.actionRoute(row));
            const pendingAsk = (0, PendingAsk_1.getAskInfo)(ask);
            return { threadId, startedAt: pendingAsk.startedAt, status: channel_base_1.SessionStatus.WaitingAsk, pendingAsk };
        }
        finally {
            await handle.release();
        }
    }
    scheduleAskTimeout(ask, route) {
        const deadline = ask.deadline;
        if (!deadline || ask.result || this.askTimers.has(ask.id))
            return;
        const timer = setTimeout(() => {
            this.askTimers.delete(ask.id);
            if (deadline > Date.now()) {
                this.scheduleAskTimeout(ask, route);
                return;
            }
            void this.enqueueAsk(route, { id: ask.id, reason: 'timeout' }).catch(error => {
                LoggerService_1.LoggerService.getLogger('SessionManager').error(`Ask timeout ${ask.id}: ${error}`);
            });
        }, Math.max(0, Math.min(deadline - Date.now(), 2_147_483_647)));
        timer.unref();
        this.askTimers.set(ask.id, timer);
    }
    cancelAskTimeout(id) {
        clearTimeout(this.askTimers.get(id));
        this.askTimers.delete(id);
    }
    actionRoute(row) {
        return {
            channelType: Config_1.config.getChannel(row.channelId)?.type ?? row.channelId,
            channelId: row.channelId, dbSessionId: row.id, sessionId: row.sessionId,
        };
    }
    async enqueueAsk(route, submission) {
        if (scorpio_ai_1.runtimeActivity.isStopping)
            return;
        const { resolved } = await ChannelDataService_1.channelDataService.getEffective(route.dbSessionId, true);
        const threadId = resolved.threadKey;
        const handle = await SaverPool_1.SaverPool.getInstance().acquire(resolved.saver, threadId);
        try {
            const pending = await (0, PendingAsk_1.loadPendingAsk)(handle.saver);
            if (pending?.id !== submission.id || pending.dbSessionId !== route.dbSessionId)
                return;
        }
        finally {
            await handle.release();
        }
        const session = this.getOrCreate(threadId);
        await session.enqueueAsk({ ...route, askSubmission: submission });
    }
    async onTriggerChannelAction(dbSessionId, ...args) {
        const row = await ChannelDataService_1.channelDataService.getSession(dbSessionId, true);
        if (!row)
            return;
        const threadId = String(row.profileId);
        const session = this.getSession(threadId);
        const route = this.actionRoute(row);
        if (typeof args[0]?.extraInfo === 'string')
            route.extraInfo = args[0].extraInfo;
        const handler = session?.actionHandler(route) ?? this.createChannel(route.channelType, new SbotSession(threadId, this), route.channelId);
        handler.onAskAnswer = async (id, answers) => {
            if (typeof id !== 'string' || !answers || typeof answers !== 'object' || Array.isArray(answers))
                return;
            await this.enqueueAsk(route, { id, answers, receivedAt: Date.now() });
        };
        await handler.onTriggerAction(...args);
    }
}
exports.SbotSessionManager = SbotSessionManager;
exports.sessionManager = new SbotSessionManager();
