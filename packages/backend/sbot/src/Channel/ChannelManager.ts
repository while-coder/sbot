import { invokeMcpTool } from "../Agent/GlobalAgentToolService";
import type { ChannelDirectory, ChannelSearchResult, ChannelAccountResolver } from 'channel.base';
import { ChannelPlugin, ChannelPluginContext, IChannelService, ChannelSessionInfo, ChannelCapability } from "channel.base";
import { ChannelUserRow, database, type ChannelSessionRow } from "../Core/Database";
import { TimeUtils, formatError } from "scorpio.ai";
import { Op } from "sequelize";
import { sessionManager } from "../Session/SessionManager";
import { channelDataService } from "../Session/ChannelDataService";
import { LoggerService, PrefixedLogger } from "../Core/LoggerService";
import { config } from "../Core/Config";
import { WEB_CHANNEL_ID, WEB_CHANNEL_TYPE } from "@sbot/shared";
import { PluginLoader } from "./PluginLoader";
import { channelPluginRegistry } from "./ChannelPluginRegistry";

const logger = LoggerService.getLogger("ChannelManager.ts");

// ── 事件去重 ──────────────────────────────────────────────────────────────────

const HourMilliseconds = 1000 * 60 * 60;
const CheckInterval = HourMilliseconds;
const ExpireTime = HourMilliseconds * 24 * 3;
let checkTime = 0;

async function filterEvent(eventId: string): Promise<boolean> {
    const now = TimeUtils.now();
    if (now >= checkTime) {
        checkTime = now + CheckInterval;
        await database.destroy(database.message, { where: { expireTime: { [Op.lt]: now } } });
    }
    if ((await database.count(database.message, { where: { id: eventId } })) > 0) return false;
    await database.create(database.message, { id: eventId, expireTime: now + ExpireTime });
    return true;
}

// ── DB 辅助函数 ───────────────────────────────────────────────────────────────

function hasChanged(row: Record<string, any>, data: Record<string, any>): boolean {
    return Object.keys(data).some(k => row[k] !== data[k]);
}

/** 解析 channel_session.metadata（JSON 字符串）；空串或非法 JSON 返回 {}。 */
function parseSessionMetadata(raw: string | undefined): Record<string, any> {
    if (!raw) return {};
    try {
        const v = JSON.parse(raw);
        return v && typeof v === 'object' ? v : {};
    } catch {
        return {};
    }
}

async function doInitSession(channelId: string, ctx: import("channel.base").InitSessionContext): Promise<{ dbUserId: number; dbSessionId: number }> {
    const { userId, userOpenId, userName, userInfo, sessionId, sessionName, userAvatar, sessionAvatar, metadata } = ctx;
    const userData: Record<string, any> = { userName, userInfo };
    if (userOpenId !== undefined) userData.openId = userOpenId;
    if (userAvatar !== undefined) userData.avatar = userAvatar;
    const [dbUser, userCreated] = await database.findOrCreate<ChannelUserRow>(database.channelUser, {
        where: { channelId, userId },
        defaults: userData,
    });
    if (!userCreated && hasChanged(dbUser, userData)) {
        await database.update(database.channelUser, userData, { where: { channelId, userId } });
    }

    const { session: dbSession } = await channelDataService.ensureSession(channelId, sessionId, {
        autoSessionName: sessionName ?? null,
        sessionAvatar,
        metadata,
    });

    return { dbUserId: dbUser.id, dbSessionId: dbSession.id };
}

// ── ChannelManager ────────────────────────────────────────────────────────────

export type SendResult = { ok: true } | { ok: false; error: string };

export class ChannelManager {
    constructor(private readonly sessionData?: SessionData) {}

    private pluginLoader = new PluginLoader();
    private services = new Map<string, IChannelService>();

    async init(): Promise<void> {
        await this.pluginLoader.loadAll();

        const channels = Object.entries(config.settings.channels || {});
        if (channels.length === 0) {
            logger.info("No channel configuration, skipping startup");
            return;
        }

        let started = 0;
        for (const [channelId] of channels) {
            if (await this.startChannel(channelId)) started++;
        }
        logger.info(`ChannelManager initialized, started ${started} channel(s)`);
    }

    private async startChannel(channelId: string): Promise<boolean> {
        const channel = config.getChannel(channelId);
        if (!channel) return false;

        if (channel.type === WEB_CHANNEL_TYPE) return false;

        const plugin = channelPluginRegistry.get(channel.type);
        if (!plugin) {
            logger.warn(`Unknown channel type [${channel.type}], skipping channel [${channel.name || channelId}]`);
            return false;
        }
        const name = channel.name ? `${channel.name} (${channelId})` : channelId;
        const label = `[${name}] (${plugin.type})`;
        // 为每个 channel 实例提供独立前缀的 logger，避免多实例日志混淆（含注入 larkClient 等渠道 SDK 的日志）
        const pluginLogger = new PrefixedLogger(logger, name);
        try {
            const ctx: ChannelPluginContext = {
                config: channel.config ?? {},
                logger: pluginLogger,
                invokeMcpTool,
                filterEvent,
                initSession: async (initCtx) => {
                    const { dbUserId, dbSessionId } = await doInitSession(channelId, initCtx);
                    return { channelId, userId: initCtx.userId, sessionId: initCtx.sessionId, dbUserId, dbSessionId };
                },
                loadSessionMetadata: async () => {
                    const rows = await database.findAll<ChannelSessionRow>(database.channelSession, { where: { channelId } });
                    const result: Record<string, Record<string, any>> = {};
                    for (const r of rows) result[r.sessionId] = parseSessionMetadata(r.metadata);
                    return result;
                },
                onReceiveMessage: async (session, query, args) =>
                    sessionManager.onReceiveChannelMessage(query, { ...args, channelType: plugin.type, channelId, dbSessionId: session.dbSessionId }),
                onTriggerAction: async (session, args) =>
                    sessionManager.onTriggerChannelAction(session.dbSessionId, args),
            };
            const service = await plugin.init(ctx);
            if (service) {
                this.services.set(channelId, service);
                logger.info(`Channel ${label} started successfully`);
                return true;
            }
            logger.warn(`Channel ${label} init returned nothing, skipped`);
            return false;
        } catch (e: any) {
            logger.error(`Channel ${label} failed to start: ${e.message}\n${e.stack}`);
            return false;
        }
    }

    private stopChannel(channelId: string): void {
        const service = this.services.get(channelId);
        if (!service) return;
        const channel = config.getChannel(channelId);
        const name = channel?.name ? `${channel.name} (${channelId})` : channelId;
        const label = `[${name}] (${channel?.type})`;
        try {
            service.dispose?.();
            this.services.delete(channelId);
            logger.info(`Channel ${label} disposed`);
        } catch (e) {
            logger.error(`Channel ${label} failed to dispose: ${e}`);
        }
    }

    getPlugin(type: string): ChannelPlugin | undefined {
        return channelPluginRegistry.get(type);
    }

    getPluginList() {
        return [
            { type: WEB_CHANNEL_TYPE, label: 'Web', configSchema: {}, builtin: true, mode: 'both' },
            ...channelPluginRegistry.list().map(({ type, label, configSchema, tools, mode }) =>
                ({ type, label, configSchema, tools, mode, builtin: false })),
        ];
    }

    async dispose(): Promise<void> {
        for (const [channelId] of this.services) {
            this.stopChannel(channelId);
        }
    }

    async reload(): Promise<void> {
        await this.dispose();
        await this.init();
        logger.info("ChannelManager reload completed");
    }

    async reloadChannel(channelId: string): Promise<void> {
        if (channelId === WEB_CHANNEL_ID) {
            logger.debug("Built-in web channel reload skipped");
            return;
        }
        this.stopChannel(channelId);
        await this.startChannel(channelId);
    }

    getChannelIds() { return Object.keys(config.settings.channels ?? {}); }
    getChannel(channelId: string) { return config.getChannel(channelId); }
    getService(channelId: string) { return this.services.get(channelId); }

    /** 由内置 channel（WEB_CHANNEL_ID）等不走 plugin 路径的 service 主动注册。dispose 时统一回收。 */
    registerService(channelId: string, service: IChannelService): void {
        this.services.set(channelId, service);
    }

    /** Keep personal authorization and discovered remote IDs scoped to one caller. */
    createMessaging() {
        return createChannelMessaging(this, this.sessionData ?? channelDataService);
    }

    /** Deliver to a configured endpoint without creating a chat session or binding personal accounts. */
    async notify(channelId: string, text: string): Promise<void> {
        const service = this.getService(channelId);
        if (!service?.defaultTarget) throw new Error('Notification target unavailable');
        await deliver(service, channelId, service.defaultTarget, { text });
    }

    sendTextToSession(dbSessionId: number, text: string): Promise<SendResult> {
        return this.sendToSession(dbSessionId, { text });
    }

    sendFileToSession(dbSessionId: number, file: string | Buffer, fileName?: string): Promise<SendResult> {
        return this.sendToSession(dbSessionId, { file: { buffer: file, originalname: fileName } });
    }

    private async sendToSession(dbSessionId: number, message: SessionMessage): Promise<SendResult> {
        try {
            const row = await (this.sessionData ?? channelDataService).getSession(dbSessionId);
            if (!row) return { ok: false, error: `session not found: dbSessionId=${dbSessionId}` };
            await deliver(this.getService(row.channelId), row.channelId, row.sessionId, message);
            return { ok: true };
        } catch (e: any) {
            logger.warn(`sendToSession(${dbSessionId}) failed: ${formatError(e, true)}`);
            return { ok: false, error: formatError(e) };
        }
    }

    async sendTextToUser(dbUserId: number, text: string): Promise<SendResult> {
        try {
            const row = await database.findOne<ChannelUserRow>(database.channelUser, { where: { id: dbUserId } });
            if (!row) return { ok: false, error: `user not found: dbUserId=${dbUserId}` };
            const service = this.services.get(row.channelId);
            if (!service?.sendTextToUser) return { ok: false, error: `channel ${row.channelId} does not support sendTextToUser` };
            await service.sendTextToUser(row.userId, text);
            return { ok: true };
        } catch (e: any) {
            const error = formatError(e);
            logger.warn(`sendTextToUser(${dbUserId}) failed: ${formatError(e, true)}`);
            return { ok: false, error };
        }
    }

    async sendFileToUser(dbUserId: number, file: string | Buffer, fileName?: string): Promise<SendResult> {
        try {
            const row = await database.findOne<ChannelUserRow>(database.channelUser, { where: { id: dbUserId } });
            if (!row) return { ok: false, error: `user not found: dbUserId=${dbUserId}` };
            const service = this.services.get(row.channelId);
            if (!service?.sendFileToUser) return { ok: false, error: `channel ${row.channelId} does not support sendFileToUser` };
            await service.sendFileToUser(row.userId, file, fileName);
            return { ok: true };
        } catch (e: any) {
            const error = formatError(e);
            logger.warn(`sendFileToUser(${dbUserId}) failed: ${formatError(e, true)}`);
            return { ok: false, error };
        }
    }

    /**
     * 返回某 channel 当前 service 的发送能力。未启动或类型未知返回空数组。
     */
    getChannelCapabilities(channelId: string): ChannelCapability[] {
        const service = this.services.get(channelId);
        if (!service) return [];
        const caps: ChannelCapability[] = [];
        if (service.createSessionHandler) caps.push(ChannelCapability.Chat);
        if (service.sendTextToSession || service.sendFileToSession) caps.push(ChannelCapability.Notify);
        if (service.sendTextToSession) caps.push(ChannelCapability.Text);
        if (service.sendFileToSession) caps.push(ChannelCapability.File);
        if (service.sendTextToUser)    caps.push(ChannelCapability.TextUser);
        if (service.sendFileToUser)    caps.push(ChannelCapability.FileUser);
        return caps;
    }

    /** 运行时加载单个插件（按 kind 分发到对应注册表）。返回 channel 插件供调用方使用。 */
    async loadPlugin(moduleOrPath: string): Promise<ChannelPlugin | undefined> {
        const plugin = this.pluginLoader.loadPlugin(moduleOrPath);
        return plugin && plugin.kind === "channel" ? plugin : undefined;
    }
}

type SessionTarget = Awaited<ReturnType<typeof channelDataService.listSessionTargets>>[number];

export interface ChannelSearch {
    sender?: 'channel' | 'user';
    channelId?: string;
    query?: string;
    localOnly?: boolean;
    offset?: number;
}

export interface ChannelRecipient {
    sessionId?: number;
    channelId?: string;
    remoteId?: string;
    recipientType?: string;
    sender?: 'channel' | 'user';
}

type SessionMessage = { text: string } | { file: { buffer: string | Buffer; originalname?: string } };

async function deliver(service: IChannelService | undefined, channelId: string, remoteId: string, message: SessionMessage, recipientType?: string) {
    if (service && !service.sendTextToSession && !service.sendFileToSession) {
        throw new Error(`Channel ${channelId} supports chat replies only. Select a notification channel.`);
    }
    if ('file' in message) {
        if (!service?.sendFileToSession) throw new Error(`channel ${channelId} does not support sendFileToSession`);
        await service.sendFileToSession(remoteId, message.file.buffer, message.file.originalname, recipientType);
    } else {
        if (!service?.sendTextToSession) throw new Error(`channel ${channelId} does not support sendTextToSession`);
        await service.sendTextToSession(remoteId, message.text, recipientType);
    }
}

type ChannelMessage = { text: string } | { file: { buffer: Buffer; originalname: string } };

type SessionData = Pick<typeof channelDataService, 'getSession' | 'listSessionTargets'>;

function createChannelMessaging(channels: ChannelManager, data: SessionData) {
    // Capture grants before any queued work. A later login cannot change this caller's sender.
    const bindings = new Map<string, { type: string; resolve: ChannelAccountResolver }>();
    for (const id of channels.getChannelIds()) {
        const type = channels.getChannel(id)?.type;
        const resolve = type && channels.getPlugin(type)?.bindAccounts?.(id);
        if (type && resolve) bindings.set(id, { type, resolve });
    }
    function resolveType(channelId: string, remoteId: string, supplied?: string) {
        const channel = channels.getChannel(channelId);
        const plugin = channel && channels.getPlugin(channel.type);
        return plugin?.resolveRecipientType?.(remoteId, supplied) ?? supplied;
    }
    const key = (channelId: string, remoteId: string, recipientType?: string) =>
        JSON.stringify([channelId, recipientType, remoteId]);
    const names = new Map<string, string>();
    // A service may use native delivery for saved sessions and destinations it discovered.
    const discovered = new Map<string, ChannelDirectory>();

    function accounts(channelId: string) {
        const channel = channels.getChannel(channelId);
        const binding = bindings.get(channelId);
        return binding && channel?.type === binding.type ? binding.resolve(channel.config) : undefined;
    }

    function routes(channelId: string, remoteId: string, recipientType?: string, row?: SessionTarget) {
        const { channel: app, user } = accounts(channelId) ?? {};
        const current = channels.getService(channelId);
        return {
            service: current?.defaultTarget === remoteId || row || discovered.get(key(channelId, remoteId, recipientType)) === current ? current : undefined,
            app: app?.accepts(remoteId, recipientType) ? app : undefined,
            user: user?.accepts(remoteId, recipientType) ? user : undefined,
        };
    }

    function describe(channelId: string, remoteId: string, recipientType?: string, row?: SessionTarget, available = routes(channelId, remoteId, recipientType, row)) {
        const channel = channels.getChannel(channelId);
        const { service, app, user } = available;
        const capabilities: string[] = [];
        if (service?.createSessionHandler) capabilities.push(ChannelCapability.Chat);
        if (service?.sendTextToSession || app?.sendText || user?.sendText) capabilities.push(ChannelCapability.Notify);
        if (service?.sendFileToSession || app?.sendFile || user?.sendFile) capabilities.push('send_file');
        return {
            capabilities,
            sessionId: row?.id, remoteId, recipientType,
            name: row?.sessionName || row?.autoSessionName || (service?.defaultTarget === remoteId && channel?.name) || names.get(key(channelId, remoteId, recipientType)) || remoteId,
            channelId, channel: channel?.name, platform: channel?.type,
            senders: [
                ...(service?.sendTextToSession || app?.sendText ? ['channel'] : []),
                ...(user?.sendText ? ['user'] : []),
            ],
            fileSenders: [
                ...(service?.sendFileToSession || app?.sendFile ? ['channel'] : []),
                ...(user?.sendFile ? ['user'] : []),
            ],
        };
    }

    async function search(input: ChannelSearch, signal = new AbortController().signal) {
        signal.throwIfAborted();
        const rows = await data.listSessionTargets(input.channelId);
        const keyword = input.query?.trim();
        const query = keyword?.toLowerCase();
        const saved = new Map<string, SessionTarget>();
        const matches = new Map<string, { channelId: string; remoteId: string; recipientType?: string; matchedBy: string[];
            kind?: ChannelSearchResult['kind']; external?: boolean }>();
        for (const row of rows) {
            const channel = channels.getChannel(row.channelId);
            const recipientType = resolveType(row.channelId, row.sessionId);
            const id = key(row.channelId, row.sessionId, recipientType);
            saved.set(id, row);
            if (query && ![row.id, row.sessionId, row.sessionName, row.autoSessionName, row.channelId, channel?.name, channel?.type]
                .some(value => String(value ?? '').toLowerCase().includes(query))) continue;
            matches.set(id, { channelId: row.channelId, remoteId: row.sessionId, recipientType, matchedBy: [] });
        }
        const ids = input.channelId ? [input.channelId] : channels.getChannelIds();
        for (const channelId of ids) {
            const remoteId = channels.getService(channelId)?.defaultTarget;
            const channel = channels.getChannel(channelId);
            if (!remoteId || input.sender === 'user') continue;
            if (query && ![channelId, channel?.name, channel?.type].some(value => value?.toLowerCase().includes(query))) continue;
            matches.set(key(channelId, remoteId), { channelId, remoteId, matchedBy: ['channel'] });
        }
        const warnings: string[] = [];
        if (keyword && !input.localOnly) {
            const lookups = new Map<ChannelDirectory, Promise<ChannelSearchResult[]>>();
            async function lookup(directory: ChannelDirectory, channelId: string, query: string) {
                try {
                    return await directory.searchSessions?.(query, signal, message => warnings.push(message)) ?? [];
                } catch {
                    warnings.push(`Remote search failed for channel ${channelId}`);
                    return [];
                }
            }
            const sources = [];
            for (const channelId of ids) {
                const service = channels.getService(channelId);
                const bound = accounts(channelId);
                for (const [identity, directory] of [['channel', service], ['channel', bound?.channel], ['user', bound?.user]] as const) {
                    if (input.sender && identity !== input.sender) continue;
                    if (!directory?.searchSessions) continue;
                    const pending = lookups.get(directory) ?? lookup(directory, channelId, keyword);
                    lookups.set(directory, pending);
                    sources.push({ channelId, identity, service: directory === service ? service : undefined, pending });
                }
            }
            // Lookups run concurrently. Merge in channel order so offsets stay stable.
            for (const { channelId, identity, service, pending } of sources) {
                const results = await pending;
                signal.throwIfAborted();
                for (const { remoteId, name, kind, external, recipientType: supplied } of results) {
                    const recipientType = resolveType(channelId, remoteId, supplied);
                    const id = key(channelId, remoteId, recipientType);
                    if (service) discovered.set(id, service);
                    if (name) names.set(id, name);
                    const matchedBy = matches.get(id)?.matchedBy ?? [];
                    if (!matchedBy.includes(identity)) matchedBy.push(identity);
                    matches.set(id, { channelId, remoteId, recipientType, matchedBy, kind, external });
                }
            }
        }
        const offset = input.offset ?? 0;
        const items = [...matches.entries()].slice(offset, offset + 50)
            .map(([id, item]) => ({ ...item, ...describe(item.channelId, item.remoteId, item.recipientType, saved.get(id)) }));
        const nextOffset = offset + items.length < matches.size ? offset + items.length : undefined;
        return { items, nextOffset, warnings: warnings.length ? warnings : undefined };
    }

    async function locate(input: ChannelRecipient) {
        const row = input.sessionId == null ? null : await data.getSession(input.sessionId);
        if (input.sessionId != null && (!row || (input.channelId && input.channelId !== row.channelId)
            || (input.remoteId && input.remoteId !== row.sessionId))) throw new Error('Channel session not found');
        const channelId = row?.channelId ?? input.channelId;
        const remoteId = row?.sessionId ?? input.remoteId ?? (channelId && channels.getService(channelId)?.defaultTarget);
        if (!channelId || !remoteId) throw new Error('Use a saved sessionId or an authorized channelId and remoteId');
        return { channelId, remoteId, recipientType: resolveType(channelId, remoteId, input.recipientType), row };
    }

    async function details(input: ChannelRecipient & { pageToken?: string }, action: 'get_user' | 'get_group' | 'get_group_members', signal = new AbortController().signal) {
        const { channelId, remoteId, recipientType } = await locate(input);
        signal.throwIfAborted();
        const bound = accounts(channelId);
        const method = action === 'get_user' ? 'getUser' : action === 'get_group' ? 'getGroup' : 'getGroupMembers';
        const sender = input.sender ?? (bound?.user?.[method] ? 'user' : 'channel');
        const directory = bound?.[sender]?.[method] ? bound[sender] : sender === 'channel' ? channels.getService(channelId) : undefined;
        if (!directory?.[method]) throw new Error('Lookup unavailable for this channel and identity');
        if (method === 'getGroupMembers') {
            const page = await directory[method]!(remoteId, input.pageToken, signal, recipientType);
            for (const member of page.items) {
                if (member.name) names.set(key(channelId, member.remoteId, resolveType(channelId, member.remoteId, member.recipientType)), member.name);
            }
            return { ...page, channelId, remoteId, recipientType, sender };
        }
        const result = await directory[method]!(remoteId, signal, recipientType);
        if (typeof result.name === 'string' && result.name) names.set(key(channelId, remoteId, recipientType), result.name);
        return { ...result, channelId, remoteId, recipientType, sender };
    }

    async function resolve(input: ChannelRecipient, isFile: boolean) {
        const { channelId, remoteId, recipientType, row } = await locate(input);
        const available = routes(channelId, remoteId, recipientType, row ?? undefined);
        const { service, app, user } = available;
        if (!service && !user && !app && !row) {
            throw new Error('Use a saved sessionId or an authorized channelId and remoteId');
        }
        const target = describe(channelId, remoteId, recipientType, row ?? undefined, available);
        if (target.capabilities.includes(ChannelCapability.Chat) && !target.senders.length && !target.fileSenders.length) {
            throw new Error('Chat replies only. Select a target with notify capability.');
        }
        const sender = input.sender ?? 'channel';
        if (!(isFile ? target.fileSenders : target.senders).includes(sender)) throw new Error('Sender unavailable for this conversation');
        const native = isFile ? service?.sendFileToSession : service?.sendTextToSession;
        const account = sender === 'user' ? user : native ? undefined : app;
        const senderLabel = account?.label ?? target.channel ?? target.channelId;
        return { target, sender, remoteId, senderLabel, account, service };
    }

    async function send(input: ChannelRecipient, message: ChannelMessage, signal = new AbortController().signal) {
        signal.throwIfAborted();
        const { target, sender, remoteId, account, service } = await resolve(input, 'file' in message);
        signal.throwIfAborted();
        if (account) {
            if ('file' in message) await account.sendFile!(remoteId, message.file, signal, target.recipientType);
            else await account.sendText!(remoteId, message.text, signal, target.recipientType);
        } else {
            if (service !== channels.getService(target.channelId)) {
                throw new Error('Channel changed. Search again before sending.');
            }
            await deliver(service, target.channelId, remoteId, message, target.recipientType);
        }
        return { channelId: target.channelId, sessionId: target.sessionId, remoteId, recipientType: target.recipientType, sender, submitted: true };
    }

    const identities = [...bindings.keys()].flatMap(channelId => {
        const bound = accounts(channelId);
        if (!bound) return [];
        const channel = channels.getChannel(channelId);
        return [{ channelId, channel: channel?.name, platform: channel?.type, user: bound.user?.self }];
    });
    return { identities, search, details, resolve, send };
}

export const channelManager = new ChannelManager();
