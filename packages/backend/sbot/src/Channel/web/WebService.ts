import fs from 'fs';
import path from 'path';
import http from 'http';
import { randomUUID } from 'crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { appendIncomingAttachments, isEmptyContent, MessageRole, MessageKind, ToolApproval, type ChatMessage, type ChatToolCall } from "scorpio.ai";
import { IChannelService, ChannelSessionHandler, SessionService } from "channel.base";
import { WsCommandType, WebChatEventType, WEB_CHANNEL_ID, WEB_CHANNEL_TYPE, ApprovalTimeoutValue } from '@sbot/shared';
import { database, type ChannelSessionRow } from "../../Core/Database";
import { sessionManager, type LocalWebTurn } from "../../Session/SessionManager";
import { SaverPool } from "../../Agent/SaverPool";
import { LoggerService } from "../../Core/LoggerService";
import { WebSocketSessionHandler } from "./WebSocketSessionHandler";
import { feishuUserService } from "channel.lark";
import { channelManager } from "../ChannelManager";
import { canAccessLocalFeishu } from "../../Feishu/FeishuAccess";

const logger = LoggerService.getLogger("WebService.ts");

/**
 * Web channel 的 IChannelService 实现：管理 ws 客户端连接、广播事件、为每个 SbotSession 创建 WebSocketSessionHandler。
 * 由 HttpServer 在创建 http.Server 后调用 attach() 完成 WS 升级路径绑定，并通过 channelManager.registerService 注册。
 */
export class WebService implements IChannelService {
    private readonly wsClients = new Set<WebSocket>();
    private readonly localApprovals = new Map<string, {
        socket: WebSocket;
        active: boolean;
        resolve: (value: ToolApproval) => boolean;
    }>();
    private wss?: WebSocketServer;
    /** sendFile(Buffer) 落盘的服务端外发文件目录。 */
    private outgoingDir?: string;

    private async resolveIncomingSession(msg: Record<string, any>): Promise<{ session: ChannelSessionRow; profileId: string; channelSessionId: string }> {
        const rawProfileId = msg.profileId as string | number | undefined;
        if (rawProfileId === undefined || rawProfileId === null || rawProfileId === '') throw new Error('profileId is required');
        const profileId = Number(rawProfileId);
        if (!Number.isInteger(profileId) || profileId <= 0) throw new Error('Invalid profileId');
        const session = await database.findOne<ChannelSessionRow>(database.channelSession, {
            where: { channelId: WEB_CHANNEL_ID, profileId },
        });
        if (!session) throw new Error(`profileId ${profileId} is not bound to a web session`);
        return { session, profileId: String(session.profileId), channelSessionId: session.sessionId };
    }

    attach(server: http.Server, outgoingDir: string): void {
        this.outgoingDir = outgoingDir;
        logger.info(`attach: outgoingDir=${outgoingDir}`);
        // noServer + manual upgrade routing: with `{ server, path }`, this WSS would
        // also respond 400 to upgrades for paths it doesn't own (e.g. /ws/pty),
        // corrupting the 101 already sent by the other WSS on the same server.
        const wss = this.wss = new WebSocketServer({ noServer: true });
        server.on('upgrade', (req, socket, head) => {
            const pathname = (req.url ?? '').split('?')[0];
            logger.debug(`upgrade: path=${pathname} from=${req.socket.remoteAddress}:${req.socket.remotePort}`);
            if (pathname !== '/ws/chat') return;
            wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
        });
        wss.on('connection', (ws, req: http.IncomingMessage) => {
            const connection = new AbortController();
            const allowLocalTools = canAccessLocalFeishu(req);
            this.wsClients.add(ws);
            const peer = `${req?.socket?.remoteAddress}:${req?.socket?.remotePort}`;
            logger.info(`ws connected: peer=${peer} clients=${this.wsClients.size}`);
            ws.on('close', (code, reason) => {
                connection.abort();
                this.wsClients.delete(ws);
                logger.info(`ws closed: peer=${peer} code=${code} reason=${reason?.toString() || ''} clients=${this.wsClients.size}`);
            });
            ws.on('error', e => logger.warn(`ws socket error: peer=${peer} err=${e?.message ?? e}`));
            ws.on('message', async (data) => {
                try {
                    const raw = data.toString();
                    const msg = JSON.parse(raw) as { type?: string;[key: string]: any };
                    const { session, profileId, channelSessionId } = await this.resolveIncomingSession(msg);
                    const bindLocalTools = (): LocalWebTurn | undefined => {
                        if (!allowLocalTools || connection.signal.aborted) return;
                        const account = feishuUserService.bindChat();
                        return {
                            messaging: channelManager.createMessaging(),
                            account,
                            connection: connection.signal,
                            approve: (session, call, timeoutMs, signal) => this.approveLocalTool(
                                ws, profileId, session, call, timeoutMs,
                                signal ? AbortSignal.any([signal, connection.signal]) : connection.signal,
                            ),
                        };
                    };
                    switch (msg.type) {
                        case WsCommandType.Query: {
                            const contentCount = Array.isArray(msg.content) ? msg.content.length : typeof msg.content === 'string' ? 1 : 0;
                            const attCount = msg.attachments?.length ?? 0;
                            // 客户端（如 vscode 插件）可在每次 Query 携带仅对本轮生效的 workPath。
                            const workPath = typeof msg.workPath === 'string' && msg.workPath.trim() ? msg.workPath : undefined;
                            const content = typeof msg.content === 'string' || Array.isArray(msg.content) ? msg.content : '';
                            const enriched = appendIncomingAttachments(content, msg.attachments);
                            if (isEmptyContent(enriched)) {
                                logger.debug(`ws query empty: profileId=${profileId} content=${contentCount} attachments=${attCount}`);
                                break;
                            }
                            await sessionManager.onReceiveChannelMessage(enriched, {
                                channelType: WEB_CHANNEL_TYPE,
                                channelId: WEB_CHANNEL_ID,
                                dbSessionId: session.id,
                                sessionId: channelSessionId,
                                workPath,
                                localTools: bindLocalTools(),
                                onSteeringRejected: message => {
                                    if (ws.readyState === WebSocket.OPEN) {
                                        ws.send(JSON.stringify({ profileId, type: WebChatEventType.Error, data: { message, steeringRejected: true } }));
                                    }
                                },
                            });
                            break;
                        }
                        case WsCommandType.Approval:
                        case WsCommandType.Ask:
                        case WsCommandType.Abort: {
                            if (msg.type === WsCommandType.Approval && typeof msg.id === 'string') {
                                const pending = this.localApprovals.get(`${profileId}/${msg.id}`);
                                if (pending) {
                                    if (pending.socket === ws && pending.active) pending.resolve(
                                        msg.approval === 'allow' ? ToolApproval.Allow : ToolApproval.Deny,
                                    );
                                    break;
                                }
                            }
                            logger.debug(`ws action: type=${msg.type} profileId=${profileId} dbSessionId=${session.id}`);
                            const localTools = msg.type === WsCommandType.Ask ? bindLocalTools() : undefined;
                            sessionManager.onTriggerWebAction(session.id, msg.type!, msg, localTools).catch(e => logger.error(`ws trigger error: ${e?.message ?? e}`));
                            break;
                        }
                        default:
                            logger.warn(`ws recv: unknown type=${msg.type} profileId=${profileId}`);
                    }
                } catch (e: any) {
                    logger.error(`ws message error: ${e?.message ?? e}`);
                }
            });
        });
    }

    private async approveLocalTool(
        ws: WebSocket, profileId: string, session: SessionService, call: ChatToolCall, timeoutMs: number, signal: AbortSignal,
    ): Promise<ToolApproval> {
        if (signal.aborted || ws.readyState !== WebSocket.OPEN) return ToolApproval.Deny;
        let activated = false;
        const emit = (type: WebChatEventType, data: Record<string, unknown>) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ profileId, type, data }));
        };
        const { id, promise } = session.enterApproval(call, timeoutMs, ToolApproval.Deny, (approvalId, remainSec) => {
            activated = true;
            const pending = this.localApprovals.get(`${profileId}/${approvalId}`);
            if (pending) pending.active = true;
            emit(WebChatEventType.ToolCall, {
                approvalId, toolCallId: call.id, name: call.name, args: call.args, approvalOnce: true,
                remainSec: remainSec || undefined,
                timeoutValue: remainSec > 0 ? ApprovalTimeoutValue.Deny : undefined,
            });
        });
        const key = `${profileId}/${id}`;
        this.localApprovals.set(key, { socket: ws, active: activated, resolve: value => session.exitApproval(id, value) });
        const cancel = () => session.exitApproval(id, ToolApproval.Deny);
        signal.addEventListener('abort', cancel, { once: true });
        try {
            return await promise;
        } finally {
            signal.removeEventListener('abort', cancel);
            this.localApprovals.delete(key);
            if (activated) emit(WebChatEventType.ApprovalDone, { id });
        }
    }

    broadcast(data: string): void {
        for (const ws of this.wsClients) {
            if (ws.readyState === WebSocket.OPEN) { ws.send(data); }
        }
    }

    /**
     * 向已连接的 ws 客户端广播一条 {@link WebChatEventType.Message} 事件。
     * 仅广播，不写 saver——saver 由调用方按需自行处理（例如以不同 kind 落库）。
     */
    broadcastMessage(profileId: string | number, message: ChatMessage, kind: MessageKind): void {
        this.broadcast(JSON.stringify({
            profileId: String(profileId),
            type: WebChatEventType.Message,
            data: { message, createdAt: Date.now() / 1000, kind },
        }));
    }

    // ── IChannelService ──

    createSessionHandler(session: SessionService): ChannelSessionHandler {
        return new WebSocketSessionHandler(session);
    }

    async sendTextToSession(sessionId: string, text: string): Promise<void> {
        await this.pushOutgoing(sessionId, text);
    }

    async sendFileToSession(sessionId: string, file: string | Buffer, fileName?: string): Promise<void> {
        let filePath: string;
        let displayName: string;
        if (typeof file === 'string') {
            filePath = file;
            displayName = fileName ?? path.basename(file);
        } else {
            if (!this.outgoingDir) throw new Error('WebService.sendFile: outgoingDir not initialized (attach() not called)');
            const name = fileName ?? 'file';
            filePath = path.join(this.outgoingDir, `${randomUUID()}-${name}`);
            fs.writeFileSync(filePath, file);
            displayName = name;
        }
        await this.pushOutgoing(sessionId, `[file: ${displayName}](${filePath})`);
    }

    /**
     * 把服务端主动外发的消息以 {@link MessageKind.Command} 写进 saver 并向已连接的 ws 客户端广播。
     * Saver 落库保证刷新后仍可见；广播让在线客户端立刻显示。两步彼此独立，单边失败不影响另一边。
     */
    private async pushOutgoing(sessionId: string, content: string): Promise<void> {
        const row = await database.findOne<ChannelSessionRow>(database.channelSession, {
            where: { channelId: WEB_CHANNEL_ID, sessionId },
        });
        if (!row) {
            logger.warn(`pushOutgoing: web session not found (sessionId=${sessionId})`);
            return;
        }
        const message: ChatMessage = { role: MessageRole.AI, content };

        try {
            const handle = await SaverPool.getInstance().acquireByDBSessionId(row.id);
            try { await handle.saver.pushMessage(message, { kind: MessageKind.Command }); }
            finally { await handle.release(); }
        } catch (e: any) {
            logger.warn(`pushOutgoing: saver push failed (dbSessionId=${row.id}): ${e?.message ?? e}`);
        }

        this.broadcast(JSON.stringify({
            profileId: String(row.profileId),
            type: WebChatEventType.Message,
            data: { message, createdAt: Date.now() / 1000, kind: MessageKind.Command },
        }));
    }

    dispose(): void {
        logger.info(`dispose: closing ${this.wsClients.size} clients`);
        for (const ws of this.wsClients) {
            try { ws.close(); } catch (_) { /* ignore */ }
        }
        this.wsClients.clear();
        try { this.wss?.close(); } catch (_) { /* ignore */ }
        this.wss = undefined;
    }
}

export const webService = new WebService();
