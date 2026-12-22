import { DesktopRemote } from './DesktopRemote';
import express from 'express';
import http from 'http';
import path from 'path';
import { config, isDev, envHttpPort } from '../Core/Config';
import { LoggerService, log4js } from '../Core/LoggerService';
import { database } from '../Core/Database';
import { agendaStorePool, agendaTriggerEnginePool } from '../Agenda';
import { runtimeActivity } from 'scorpio.ai';
import { CodexCliService } from '../Agent/CodexCliService';
import { channelManager } from '../Channel/ChannelManager';
import { WEB_CHANNEL_ID } from '@sbot/shared';
import { webService } from '../Channel/web/WebService';
import { ptyService, listShells } from '../Channel/web/PtyService';
import { api } from '../utils';

import type { RouteContext } from './routes/types';
import { systemRoutes } from './routes/system';
import { settingsRoutes } from './routes/settings';
import { filesystemRoutes } from './routes/filesystem';
import { mcpRoutes } from './routes/mcp';
import { skillRoutes } from './routes/skills';
import { promptRoutes } from './routes/prompts';
import { dataRoutes } from './routes/data';
import { agendaRoutes } from './routes/agendas';
import { memoryRoutes } from './routes/memories';
import { userRoutes } from './routes/users';
import { logRoutes } from './routes/logs';
import { chatRoutes } from './routes/chat';
import { registerFeishuRoutes } from './routes/feishu';

const logger = LoggerService.getLogger('HttpServer.ts');

class HttpServer {
    private remote?: DesktopRemote;
    private server?: http.Server;
    private shutdownPromise?: Promise<void>;

    async shutdown(): Promise<void> {
        if (!this.shutdownPromise) this.shutdownPromise = this.shutdownInternal();
        return this.shutdownPromise;
    }

    private async shutdownInternal(): Promise<void> {
        this.remote?.close();
        runtimeActivity.beginShutdown();
        logger.info(`Shutting down services: stopped accepting new work; waiting for ${runtimeActivity.active} active task(s)...`);
        try {
            agendaTriggerEnginePool.stopAll();
            // 立即停止接收新连接；已建立的 HTTP / WebSocket 连接会保留到现有任务排空。
            const closeServer = this.server
                ? new Promise<void>((resolve, reject) => this.server!.close(err => err ? reject(err) : resolve()))
                : Promise.resolve();
            await runtimeActivity.waitForIdle();
            await CodexCliService.closeAll();
            agendaStorePool.disposeAll();
            await channelManager.dispose();
            ptyService.dispose();
            await closeServer;
            await database.sequelize.close();
            logger.info('All services stopped');
        } catch (e: any) {
            logger.error(`Shutdown error: ${e?.message ?? e}`);
        }
        log4js.shutdown(() => process.exit(0));
    }

    /** Build settings response with agents dynamically injected from directories */
    private settingsWithAgents() {
        const agents: Record<string, any> = {};
        for (const a of config.listAgents()) agents[a.id] = a;
        return { ...config.settings, agents, channelDefaults: config.getChannelDefaults() };
    }

    async start() {
        // 环境变量端口覆盖（桌面启动器注入）优先；其次 dev 固定 5510 避开生产端口
        const port = envHttpPort() ?? (isDev ? 5510 : config.getHttpPort());
        const app = express();
        app.use(express.json());

        // CORS
        app.all(/(.*)/, (req, res, next) => {
            res.header('Access-Control-Allow-Origin', '*');
            res.header('Access-Control-Allow-Credentials', 'true');
            res.header('Access-Control-Allow-Headers', 'Content-Type,Content-Length,Authorization,Accept,X-Requested-With');
            res.header('Access-Control-Allow-Methods', 'PUT,POST,GET,DELETE,OPTIONS');
            const desktopAgendaPreflight = process.env.SBOT_DESKTOP === '1' && process.env.SBOT_HTTP_HOST === '127.0.0.1'
                && req.method === 'OPTIONS' && req.get('Access-Control-Request-Method') === 'PATCH'
                && /^\/api\/agendas\/\d+$/.test(req.path);
            if (desktopAgendaPreflight) {
                res.vary('Origin').vary('Access-Control-Request-Method');
                const origin = req.get('Origin');
                if (origin === 'http://tauri.localhost' || origin === 'tauri://localhost'
                    || (isDev && origin === 'http://localhost:1520')) {
                    res.header('Access-Control-Allow-Origin', origin);
                    res.header('Access-Control-Allow-Methods', 'PATCH');
                }
            }
            res.header('Access-Control-Max-Age', '86400');
            if (req.method === 'OPTIONS') { res.sendStatus(200); return; }
            next();
        });


        const server = this.server = http.createServer(app);
        if (process.env.SBOT_DESKTOP === '1' && process.env.SBOT_HTTP_HOST === '127.0.0.1') {
            this.remote = new DesktopRemote(config.getConfigPath('desktop-remote.json'), server);
            this.remote.register(app);
        }

        // 静态文件
        app.use('/webui', express.static(path.resolve(__dirname, '../../webui')));
        app.use('/assets', express.static(config.getConfigPath('assets', true)));
        app.get('/', (_req, res) => res.redirect('/webui/'));

        const outgoingDir = config.getConfigPath('outgoing', true);

        const ctx: RouteContext = {
            settingsWithAgents: () => this.settingsWithAgents(),
            shutdown: () => this.shutdown(),
        };

        // 注册顺序与原 HttpServer 内部 registerXxxRoutes 调用顺序保持一致；
        // settings.ts 注册 agents、channels 和 sessions 的路由。
        systemRoutes.register(app, ctx);
        settingsRoutes.register(app, ctx);
        filesystemRoutes.register(app, ctx);
        mcpRoutes.register(app, ctx);
        skillRoutes.register(app, ctx);
        promptRoutes.register(app, ctx);
        dataRoutes.register(app, ctx);
        agendaRoutes.register(app, ctx);
        memoryRoutes.register(app, ctx);
        logRoutes.register(app, ctx);
        userRoutes.register(app, ctx);
        chatRoutes.register(app, ctx);
        registerFeishuRoutes(app);

        app.get('/api/pty/shells', api(() => listShells()));

        // HTTP + WebSocket 服务：把 ws 升级路径与 web channel 运行时交给 WebService，
        // 然后注册到 channelManager，让消息出路与 dispose 生命周期与其他 channel 对齐
        webService.attach(server, outgoingDir);
        ptyService.attach(server);
        channelManager.registerService(WEB_CHANNEL_ID, webService);

        // 桌面启动器等场景可通过 SBOT_HTTP_HOST 限定绑定地址；默认不传，保持绑全部网卡
        const host = process.env.SBOT_HTTP_HOST || undefined;
        server.listen(port, host, () => {
            const address = server.address();
            if (address && typeof address !== 'string') {
                const localHost = address.family === 'IPv6'
                    ? `[${address.address === '::' ? '::1' : address.address}]`
                    : address.address === '0.0.0.0' ? '127.0.0.1' : address.address;
                config.localApiOrigin = `http://${localHost}:${address.port}`;
            }
            void this.remote?.restore();
            logger.info(`HTTP server started, admin UI available at: http://127.0.0.1:${port}`);
        });

    }
}

export const httpServer = new HttpServer();
