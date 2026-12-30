import "reflect-metadata";
import { ICommand, MessageType, MessageRole, MessageKind, type ChatToolCall, type ToolApproval, type MessageContent, trimContent, isEmptyContent, runtimeActivity } from "scorpio.ai";
import { SessionManager, SessionService, SessionStatus, ChannelMessageArgs, ChannelSessionHandler, type SessionInfo } from "channel.base";
import { type AgentTool } from "scorpio.ai";
import { WEB_CHANNEL_ID, WsCommandType } from "@sbot/shared";
import { config } from "../Core/Config";
import { channelDataService, type EffectiveSession } from "./ChannelDataService";
import { getSessionName } from "../utils";
import { channelManager } from "../Channel/ChannelManager";
import { createProcessAIHandler } from "../Processing/createProcessAIHandler";
import { SaverPool } from "../Agent/SaverPool";
import { MiddlewarePipeline } from "../Middleware/MiddlewarePipeline";
import { intentFilterMiddleware } from "../Middleware/intentFilter";
import type { MessageContext } from "../Middleware/types";

import { getBuiltInCommands } from "./BuiltInCommands";
import { database, type ChannelSessionRow } from "../Core/Database";
import { LoggerService } from "../Core/LoggerService";
import { getAskInfo, loadPendingAsk, type AskSubmission, type PendingAsk } from "../Processing/PendingAsk";
import type { FeishuChatAccount } from "channel.lark";

export interface LocalWebTurn {
    messaging: ReturnType<typeof channelManager.createMessaging>;
    account?: FeishuChatAccount;
    connection: AbortSignal;
    approve(session: SessionService, call: ChatToolCall, timeoutMs: number, signal?: AbortSignal): Promise<ToolApproval>;
}

export interface ChannelRouteArgs extends ChannelMessageArgs {
    channelType: string;
    channelId: string;
    dbSessionId: number;
    mentionBot?: boolean;
    headless?: boolean;
    agentTools?: AgentTool[];
    toolWhitelist?: string[];
    onComplete?: (error?: any) => void;
    onSteeringRejected?: (message: string) => void;
    askSubmission?: AskSubmission;
    receivedAt?: number;
    localTools?: LocalWebTurn;
}

type AcceptSteering = (query: MessageContent, onRejected: () => void) => boolean;

interface SessionSteering {
    dbSessionId: number;
    localConnection?: AbortSignal;
    accept?: AcceptSteering;
    waitingForAsk?: boolean;
    startup: { query: MessageContent; args: ChannelRouteArgs; onRejected: () => void }[];
}

const processAIHandler = createProcessAIHandler();

// ── Per-session concrete class ──

class SbotSession extends SessionService {
    private manager: SbotSessionManager;
    private channel?: ChannelSessionHandler;
    private channelId?: string;
    private activeSteering?: SessionSteering;
    private readonly queuedAsks = new Set<string>();

    constructor(threadId: string, manager: SbotSessionManager) {
        super(threadId, config.getConfigPath(`profiles/${threadId}/settings.json`));
        this.manager = manager;
    }

    private getChannel(args: ChannelRouteArgs) {
        if (!this.channel || this.channelId !== args.channelId) {
            this.channel = this.manager.createChannel(args.channelType, this, args.channelId);
            this.channelId = args.channelId;
        }
        return this.channel;
    }

    protected async onProcessStart(query: MessageContent, args: ChannelRouteArgs, messageType: MessageType): Promise<string | void> {
        if (messageType === MessageType.AI && args.channelId === WEB_CHANNEL_ID) {
            this.activeSteering = { dbSessionId: args.dbSessionId, localConnection: args.localTools?.connection, startup: [] };
        }
        await this.getChannel(args).onProcessStart(query, args, messageType);
        const channelName = config.getChannel(args.channelId)?.name;
        const sessionName = await getSessionName(args.dbSessionId);
        return [args.channelType, channelName ?? args.channelId, sessionName].filter(Boolean).join('/');
    }

    protected async processAI(query: MessageContent, args: ChannelRouteArgs): Promise<void> {
        const active = this.activeSteering;
        await this.getChannel(args).processAI(query, {
            ...args,
            registerSteering: (accept: AcceptSteering) => {
                if (!active) return;
                active.waitingForAsk = false;
                active.accept = accept;
                for (const input of active.startup.splice(0)) {
                    if (!accept(input.query, input.onRejected)) input.onRejected();
                }
            },
            registerAskFollowUps: () => {
                if (!active) return;
                active.waitingForAsk = true;
                for (const input of active.startup.splice(0)) {
                    void super.onReceiveMessage(input.query, input.args);
                }
            },
        });
    }

    handleFollowUp(query: MessageContent, args: ChannelRouteArgs): boolean {
        if (args.headless || args.channelId !== WEB_CHANNEL_ID || !this.isProcessingQueue) return false;
        const onRejected = () => args.onSteeringRejected?.('该消息未发送。当前运行无法接收引导，请在运行结束后重发。');
        const active = this.activeSteering;
        if (active?.dbSessionId !== args.dbSessionId ||
            (active.localConnection && active.localConnection !== args.localTools?.connection) ||
            (typeof query === 'string' && query.startsWith('/'))) {
            onRejected();
        } else if (active.waitingForAsk) {
            void super.onReceiveMessage(query, args);
        } else if (active.accept) {
            if (!active.accept(query, onRejected)) onRejected();
        } else {
            active.startup.push({ query, args, onRejected });
        }
        return true;
    }

    override async onReceiveMessage(query: MessageContent, args: ChannelRouteArgs): Promise<void> {
        if (!this.handleFollowUp(query, args)) await super.onReceiveMessage(query, args);
    }

    protected async onCommandResult(query: string, content: string, args: ChannelRouteArgs): Promise<void> {
        if (args.dbSessionId != null) {
            try {
                const handle = await SaverPool.getInstance().acquireByDBSessionId(args.dbSessionId);
                try {
                    await handle.saver.pushMessage({ role: MessageRole.Human, content: query }, { kind: MessageKind.Command });
                    await handle.saver.pushMessage({ role: MessageRole.AI, content }, { kind: MessageKind.Command });
                } finally {
                    await handle.release();
                }
            } catch {
                // saver 未配置或解析失败，跳过持久化（与原行为一致）
            }
        }
        await this.getChannel(args).onChatMessage(
            { role: MessageRole.AI, content },
            { ...args, messageKind: MessageKind.Command },
        );
    }

    protected async onProcessEnd(query: MessageContent, args: ChannelRouteArgs, messageType: MessageType, error?: any): Promise<void> {
        if (args.askSubmission) this.queuedAsks.delete(args.askSubmission.id);
        const active = this.activeSteering;
        this.activeSteering = undefined;
        for (const input of active?.startup ?? []) input.onRejected();
        await this.getChannel(args).onProcessEnd(query, args, messageType, error);
        if (args.onComplete) {
            args.onComplete(error);
        }
        if (this.messageQueue.length === 0) {
            this.manager.end(this.threadId);
        }
    }

    protected async getAllCommands(): Promise<ICommand[]> {
        return getBuiltInCommands();
    }

    enqueueAsk(args: ChannelRouteArgs): Promise<void> {
        const id = args.askSubmission?.id;
        if (!id || this.queuedAsks.has(id)) return Promise.resolve();
        this.queuedAsks.add(id);
        return super.onReceiveMessage('', args);
    }

    actionHandler(route: ChannelRouteArgs): ChannelSessionHandler {
        if (this.channel && this.channelId === route.channelId) return this.channel;
        return this.manager.createChannel(route.channelType, this, route.channelId);
    }

    async dismissPendingAsk(ask: PendingAsk, route: ChannelRouteArgs): Promise<void> {
        this.manager.cancelAskTimeout(ask.id);
        if (ask.dbSessionId === route.dbSessionId) await this.getChannel(route).dismissAsk(ask.id);
    }

    async resolveSessionConfig(args: any): Promise<EffectiveSession | undefined> {
        if (args?.dbSessionId == null) return undefined;
        return await channelDataService.getEffective(args.dbSessionId);
    }
}

// ── Merge helpers ──

interface MergeBufferEntry {
    items: { query: MessageContent; args: ChannelRouteArgs }[];
    timer: ReturnType<typeof setTimeout>;
}

function mergeMessageContents(items: { query: MessageContent }[]): MessageContent {
    if (items.length === 1) return items[0].query;

    const parts: Array<string | { type: string; text?: string;[key: string]: any }> = [];
    for (const { query } of items) {
        if (typeof query === 'string') {
            parts.push(query);
        } else {
            for (const part of query) {
                parts.push(part);
            }
        }
    }

    // 相邻纯文本合并
    const merged: Array<string | { type: string; text?: string;[key: string]: any }> = [];
    for (const part of parts) {
        const prev = merged[merged.length - 1];
        if (typeof part === 'string') {
            if (typeof prev === 'string') {
                merged[merged.length - 1] = prev + '\n' + part;
            } else if (prev && typeof prev === 'object' && prev.type === 'text' && prev.text != null) {
                merged[merged.length - 1] = { ...prev, text: prev.text + '\n' + part };
            } else {
                merged.push(part);
            }
        } else if (part.type === 'text' && part.text != null) {
            if (typeof prev === 'string') {
                merged[merged.length - 1] = prev + '\n' + part.text;
            } else if (prev && typeof prev === 'object' && prev.type === 'text' && prev.text != null) {
                merged[merged.length - 1] = { ...prev, text: prev.text + '\n' + part.text };
            } else {
                merged.push(part);
            }
        } else {
            merged.push(part);
        }
    }

    if (merged.length === 1 && typeof merged[0] === 'string') return merged[0];
    return merged.map(p => typeof p === 'string' ? { type: 'text', text: p } : p);
}

// ── Session manager singleton ──

export class SbotSessionManager extends SessionManager {
    private mergeBuffers = new Map<string, MergeBufferEntry>();
    private askTimers = new Map<string, ReturnType<typeof setTimeout>>();
    readonly messagePipeline = new MiddlewarePipeline<MessageContext>();

    constructor() {
        super();
        this.messagePipeline.use(intentFilterMiddleware);
    }

    protected createSession(threadId: string): SessionService {
        return new SbotSession(threadId, this);
    }

    createChannel(type: string, session: SessionService, channelId?: string): ChannelSessionHandler {
        const service = channelId ? channelManager.getService(channelId) : undefined;
        if (!service) {
            throw new Error(`Channel service "${channelId}" not found`);
        }
        const sessionHandler = service.createSessionHandler(session);
        sessionHandler.setProcessAIHandler(processAIHandler);
        return sessionHandler;
    }

    // thread id 在每次消息进入时按 dbSessionId 现查一次 profile.id —— 用户切换 profile 后立即生效
    // session 一定先经 doInitSession / channelDataService.ensureSession 创建并建好 auto profile，所以 profileId > 0 由调用链保证
    private async resolveThreadId(dbSessionId: number): Promise<string> {
        const session = await channelDataService.getSession(dbSessionId, true);
        return String(session!.profileId);
    }

    // ── Channel entry points ──

    async onReceiveChannelMessage(query: MessageContent, args: ChannelRouteArgs): Promise<void> {
        if (runtimeActivity.isStopping) return;
        args = { ...args, receivedAt: Date.now() };
        query = trimContent(query);
        if (isEmptyContent(query)) return;

        const threadId = await this.resolveThreadId(args.dbSessionId);

        const active = this.getSession(threadId) as SbotSession | undefined;
        if (active?.handleFollowUp(query, args)) return;

        // 定时触发和命令消息跳过意图过滤和消息合并，直接透传
        if (args.headless || (typeof query === 'string' && query.trimStart().startsWith('/'))) {
            const session = this.getOrCreate(threadId);
            await session.onReceiveMessage(query, args);
            return;
        }

        // 消息合并：mergeWindow > 0 时，缓存消息并 debounce
        const channel = args.channelId ? config.getChannel(args.channelId) : undefined;
        const mergeWindow = args.channelId === WEB_CHANNEL_ID ? undefined : channel?.mergeWindow;
        if (!args.localTools && mergeWindow && mergeWindow > 0) {
            const existing = this.mergeBuffers.get(threadId);
            if (existing) {
                clearTimeout(existing.timer);
                existing.items.push({ query, args });
            } else {
                this.mergeBuffers.set(threadId, { items: [{ query, args }], timer: null! });
            }
            const entry = this.mergeBuffers.get(threadId)!;
            entry.timer = setTimeout(() => this.flushMergeBuffer(threadId), mergeWindow);
            return;
        }

        await this.dispatchToSession(threadId, query, args);
    }

    private async flushMergeBuffer(threadId: string): Promise<void> {
        const entry = this.mergeBuffers.get(threadId);
        if (!entry) return;
        this.mergeBuffers.delete(threadId);

        const mergedQuery = mergeMessageContents(entry.items);
        const lastArgs = entry.items[entry.items.length - 1].args;
        await this.dispatchToSession(threadId, mergedQuery, lastArgs);
    }

    private async dispatchToSession(threadId: string, query: MessageContent, args: ChannelRouteArgs): Promise<void> {
        if (runtimeActivity.isStopping) return;
        const ctx: MessageContext = { query, args, threadId, filtered: false };
        await this.messagePipeline.execute(ctx, async (c) => {
            if (c.filtered) return;
            const session = this.getOrCreate(c.threadId);
            await session.onReceiveMessage(c.query, c.args);
        });
    }

    // ── Trigger action routing ──

    async getWebSessionStatus(threadId: string): Promise<SessionInfo | undefined> {
        const active = this.getInfo(threadId);
        if (active?.pendingAsk || active?.pendingApproval) return active;
        const row = await database.findOne<ChannelSessionRow>(database.channelSession, {
            where: { channelId: WEB_CHANNEL_ID, profileId: threadId },
        });
        if (!row) return active;
        const effective = await channelDataService.getEffective(row.id, true);
        const { saver } = effective.resolved;
        if (!config.getSaver(saver)) return active;
        const handle = await SaverPool.getInstance().acquire(saver, threadId);
        try {
            const ask = await loadPendingAsk(handle.saver);
            if (!ask || ask.dbSessionId !== row.id) return active;
            if (ask.result && active) return active;
            this.scheduleAskTimeout(ask, this.actionRoute(row));
            const pendingAsk = getAskInfo(ask);
            return { threadId, startedAt: pendingAsk.startedAt, status: SessionStatus.WaitingAsk, pendingAsk };
        } finally {
            await handle.release();
        }
    }

    scheduleAskTimeout(ask: PendingAsk, route: ChannelRouteArgs): void {
        const deadline = ask.deadline;
        if (!deadline || ask.result || this.askTimers.has(ask.id)) return;
        const timer = setTimeout(() => {
            this.askTimers.delete(ask.id);
            if (deadline > Date.now()) {
                this.scheduleAskTimeout(ask, route);
                return;
            }
            void this.enqueueAsk(route, { id: ask.id, reason: 'timeout' }).catch(error => {
                LoggerService.getLogger('SessionManager').error(`Ask timeout ${ask.id}: ${error}`);
            });
        }, Math.max(0, Math.min(deadline - Date.now(), 2_147_483_647)));
        timer.unref();
        this.askTimers.set(ask.id, timer);
    }

    cancelAskTimeout(id: string): void {
        clearTimeout(this.askTimers.get(id));
        this.askTimers.delete(id);
    }

    private actionRoute(row: ChannelSessionRow): ChannelRouteArgs {
        return {
            channelType: config.getChannel(row.channelId)?.type ?? row.channelId,
            channelId: row.channelId, dbSessionId: row.id, sessionId: row.sessionId,
        };
    }

    private async enqueueAsk(route: ChannelRouteArgs, submission: AskSubmission): Promise<void> {
        if (runtimeActivity.isStopping) return;
        const { resolved } = await channelDataService.getEffective(route.dbSessionId, true);
        const threadId = resolved.threadKey;
        const handle = await SaverPool.getInstance().acquire(resolved.saver, threadId);
        try {
            const pending = await loadPendingAsk(handle.saver);
            if (pending?.id !== submission.id || pending.dbSessionId !== route.dbSessionId) return;
        } finally {
            await handle.release();
        }
        const session = this.getOrCreate(threadId) as SbotSession;
        await session.enqueueAsk({ ...route, askSubmission: submission });
    }

    onTriggerChannelAction(dbSessionId: number, ...args: any[]): Promise<void> {
        return this.triggerAction(dbSessionId, args);
    }

    onTriggerWebAction(dbSessionId: number, type: string, msg: Record<string, any>, localTools?: LocalWebTurn): Promise<void> {
        return this.triggerAction(dbSessionId, [type, msg], localTools);
    }

    private async triggerAction(dbSessionId: number, args: any[], localTools?: LocalWebTurn): Promise<void> {
        const row = await channelDataService.getSession(dbSessionId, true);
        if (!row) return;
        const threadId = String(row.profileId);
        const session = this.getSession(threadId) as SbotSession | undefined;
        const route = this.actionRoute(row);
        if (row.channelId === WEB_CHANNEL_ID && args[0] === WsCommandType.Abort && typeof args[1]?.askId === 'string') {
            const id = args[1].askId;
            if (this.getInfo(threadId)?.pendingAsk?.id !== id) {
                await this.enqueueAsk(route, { id, reason: 'cancelled' });
                return;
            }
        }
        if (typeof args[0]?.extraInfo === 'string') route.extraInfo = args[0].extraInfo;
        const handler = session?.actionHandler(route) ?? this.createChannel(route.channelType, new SbotSession(threadId, this), route.channelId);
        handler.onAskAnswer = async (id, answers) => {
            if (typeof id !== 'string' || !answers || typeof answers !== 'object' || Array.isArray(answers)) return;
            await this.enqueueAsk({ ...route, localTools }, { id, answers, receivedAt: Date.now() });
        };
        await handler.onTriggerAction(...args);
    }
}

export const sessionManager = new SbotSessionManager();
