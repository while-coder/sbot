"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.webService = exports.WebService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const ws_1 = require("ws");
const scorpio_ai_1 = require("scorpio.ai");
const shared_1 = require("@sbot/shared");
const Database_1 = require("../../Core/Database");
const SessionManager_1 = require("../../Session/SessionManager");
const SaverPool_1 = require("../../Agent/SaverPool");
const LoggerService_1 = require("../../Core/LoggerService");
const WebSocketSessionHandler_1 = require("./WebSocketSessionHandler");
const logger = LoggerService_1.LoggerService.getLogger("WebService.ts");
/**
 * Web channel 的 IChannelService 实现：管理 ws 客户端连接、广播事件、为每个 SbotSession 创建 WebSocketSessionHandler。
 * 由 HttpServer 在创建 http.Server 后调用 attach() 完成 WS 升级路径绑定，并通过 channelManager.registerService 注册。
 */
class WebService {
    wsClients = new Set();
    wss;
    /** sendFile(Buffer) 落盘的服务端外发文件目录。 */
    outgoingDir;
    async resolveIncomingSession(msg) {
        const rawProfileId = msg.profileId;
        if (rawProfileId === undefined || rawProfileId === null || rawProfileId === '')
            throw new Error('profileId is required');
        const profileId = Number(rawProfileId);
        if (!Number.isInteger(profileId) || profileId <= 0)
            throw new Error('Invalid profileId');
        const session = await Database_1.database.findOne(Database_1.database.channelSession, {
            where: { channelId: shared_1.WEB_CHANNEL_ID, profileId },
        });
        if (!session)
            throw new Error(`profileId ${profileId} is not bound to a web session`);
        return { session, profileId: String(session.profileId), channelSessionId: session.sessionId };
    }
    attach(server, outgoingDir) {
        this.outgoingDir = outgoingDir;
        logger.info(`attach: outgoingDir=${outgoingDir}`);
        // noServer + manual upgrade routing: with `{ server, path }`, this WSS would
        // also respond 400 to upgrades for paths it doesn't own (e.g. /ws/pty),
        // corrupting the 101 already sent by the other WSS on the same server.
        const wss = this.wss = new ws_1.WebSocketServer({ noServer: true });
        server.on('upgrade', (req, socket, head) => {
            const pathname = (req.url ?? '').split('?')[0];
            logger.debug(`upgrade: path=${pathname} from=${req.socket.remoteAddress}:${req.socket.remotePort}`);
            if (pathname !== '/ws/chat')
                return;
            wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
        });
        wss.on('connection', (ws, req) => {
            this.wsClients.add(ws);
            const peer = `${req?.socket?.remoteAddress}:${req?.socket?.remotePort}`;
            logger.info(`ws connected: peer=${peer} clients=${this.wsClients.size}`);
            ws.on('close', (code, reason) => {
                this.wsClients.delete(ws);
                logger.info(`ws closed: peer=${peer} code=${code} reason=${reason?.toString() || ''} clients=${this.wsClients.size}`);
            });
            ws.on('error', e => logger.warn(`ws socket error: peer=${peer} err=${e?.message ?? e}`));
            ws.on('message', async (data) => {
                try {
                    const raw = data.toString();
                    const msg = JSON.parse(raw);
                    const { session, profileId, channelSessionId } = await this.resolveIncomingSession(msg);
                    switch (msg.type) {
                        case shared_1.WsCommandType.Query: {
                            const contentCount = Array.isArray(msg.content) ? msg.content.length : typeof msg.content === 'string' ? 1 : 0;
                            const attCount = msg.attachments?.length ?? 0;
                            // 客户端（如 vscode 插件）可在每次 Query 携带仅对本轮生效的 workPath。
                            const workPath = typeof msg.workPath === 'string' && msg.workPath.trim() ? msg.workPath : undefined;
                            const content = typeof msg.content === 'string' || Array.isArray(msg.content) ? msg.content : '';
                            const enriched = (0, scorpio_ai_1.appendIncomingAttachments)(content, msg.attachments);
                            if ((0, scorpio_ai_1.isEmptyContent)(enriched)) {
                                logger.debug(`ws query empty: profileId=${profileId} content=${contentCount} attachments=${attCount}`);
                                break;
                            }
                            await SessionManager_1.sessionManager.onReceiveChannelMessage(enriched, {
                                channelType: shared_1.WEB_CHANNEL_TYPE,
                                channelId: shared_1.WEB_CHANNEL_ID,
                                dbSessionId: session.id,
                                sessionId: channelSessionId,
                                workPath,
                                onSteeringRejected: message => {
                                    if (ws.readyState === ws_1.WebSocket.OPEN) {
                                        ws.send(JSON.stringify({ profileId, type: shared_1.WebChatEventType.Error, data: { message, steeringRejected: true } }));
                                    }
                                },
                            });
                            break;
                        }
                        case shared_1.WsCommandType.Approval:
                        case shared_1.WsCommandType.Ask:
                        case shared_1.WsCommandType.Abort: {
                            logger.debug(`ws action: type=${msg.type} profileId=${profileId} dbSessionId=${session.id}`);
                            SessionManager_1.sessionManager.onTriggerChannelAction(session.id, msg.type, msg).catch(e => logger.error(`ws trigger error: ${e?.message ?? e}`));
                            break;
                        }
                        default:
                            logger.warn(`ws recv: unknown type=${msg.type} profileId=${profileId}`);
                    }
                }
                catch (e) {
                    logger.error(`ws message error: ${e?.message ?? e}`);
                }
            });
        });
    }
    broadcast(data) {
        for (const ws of this.wsClients) {
            if (ws.readyState === ws_1.WebSocket.OPEN) {
                ws.send(data);
            }
        }
    }
    /**
     * 向已连接的 ws 客户端广播一条 {@link WebChatEventType.Message} 事件。
     * 仅广播，不写 saver——saver 由调用方按需自行处理（例如以不同 kind 落库）。
     */
    broadcastMessage(profileId, message, kind) {
        this.broadcast(JSON.stringify({
            profileId: String(profileId),
            type: shared_1.WebChatEventType.Message,
            data: { message, createdAt: Date.now() / 1000, kind },
        }));
    }
    // ── IChannelService ──
    createSessionHandler(session) {
        return new WebSocketSessionHandler_1.WebSocketSessionHandler(session);
    }
    async sendTextToSession(sessionId, text) {
        await this.pushOutgoing(sessionId, text);
    }
    async sendFileToSession(sessionId, file, fileName) {
        let filePath;
        let displayName;
        if (typeof file === 'string') {
            filePath = file;
            displayName = fileName ?? path_1.default.basename(file);
        }
        else {
            if (!this.outgoingDir)
                throw new Error('WebService.sendFile: outgoingDir not initialized (attach() not called)');
            const name = fileName ?? 'file';
            filePath = path_1.default.join(this.outgoingDir, `${(0, crypto_1.randomUUID)()}-${name}`);
            fs_1.default.writeFileSync(filePath, file);
            displayName = name;
        }
        await this.pushOutgoing(sessionId, `[file: ${displayName}](${filePath})`);
    }
    /**
     * 把服务端主动外发的消息以 {@link MessageKind.Command} 写进 saver 并向已连接的 ws 客户端广播。
     * Saver 落库保证刷新后仍可见；广播让在线客户端立刻显示。两步彼此独立，单边失败不影响另一边。
     */
    async pushOutgoing(sessionId, content) {
        const row = await Database_1.database.findOne(Database_1.database.channelSession, {
            where: { channelId: shared_1.WEB_CHANNEL_ID, sessionId },
        });
        if (!row) {
            logger.warn(`pushOutgoing: web session not found (sessionId=${sessionId})`);
            return;
        }
        const message = { role: scorpio_ai_1.MessageRole.AI, content };
        try {
            const handle = await SaverPool_1.SaverPool.getInstance().acquireByDBSessionId(row.id);
            try {
                await handle.saver.pushMessage(message, { kind: scorpio_ai_1.MessageKind.Command });
            }
            finally {
                await handle.release();
            }
        }
        catch (e) {
            logger.warn(`pushOutgoing: saver push failed (dbSessionId=${row.id}): ${e?.message ?? e}`);
        }
        this.broadcast(JSON.stringify({
            profileId: String(row.profileId),
            type: shared_1.WebChatEventType.Message,
            data: { message, createdAt: Date.now() / 1000, kind: scorpio_ai_1.MessageKind.Command },
        }));
    }
    dispose() {
        logger.info(`dispose: closing ${this.wsClients.size} clients`);
        for (const ws of this.wsClients) {
            try {
                ws.close();
            }
            catch (_) { /* ignore */ }
        }
        this.wsClients.clear();
        try {
            this.wss?.close();
        }
        catch (_) { /* ignore */ }
        this.wss = undefined;
    }
}
exports.WebService = WebService;
exports.webService = new WebService();
