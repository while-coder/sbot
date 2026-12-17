"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.httpServer = void 0;
const express_1 = __importDefault(require("express"));
const http_1 = __importDefault(require("http"));
const path_1 = __importDefault(require("path"));
const Config_1 = require("../Core/Config");
const LoggerService_1 = require("../Core/LoggerService");
const Database_1 = require("../Core/Database");
const Agenda_1 = require("../Agenda");
const scorpio_ai_1 = require("scorpio.ai");
const ChannelManager_1 = require("../Channel/ChannelManager");
const shared_1 = require("@sbot/shared");
const WebService_1 = require("../Channel/web/WebService");
const PtyService_1 = require("../Channel/web/PtyService");
const utils_1 = require("../utils");
const system_1 = require("./routes/system");
const settings_1 = require("./routes/settings");
const filesystem_1 = require("./routes/filesystem");
const mcp_1 = require("./routes/mcp");
const skills_1 = require("./routes/skills");
const prompts_1 = require("./routes/prompts");
const data_1 = require("./routes/data");
const agendas_1 = require("./routes/agendas");
const memories_1 = require("./routes/memories");
const users_1 = require("./routes/users");
const logs_1 = require("./routes/logs");
const chat_1 = require("./routes/chat");
const logger = LoggerService_1.LoggerService.getLogger('HttpServer.ts');
class HttpServer {
    server;
    shutdownPromise;
    async shutdown() {
        if (!this.shutdownPromise)
            this.shutdownPromise = this.shutdownInternal();
        return this.shutdownPromise;
    }
    async shutdownInternal() {
        scorpio_ai_1.runtimeActivity.beginShutdown();
        logger.info(`Shutting down services: stopped accepting new work; waiting for ${scorpio_ai_1.runtimeActivity.active} active task(s)...`);
        try {
            Agenda_1.agendaTriggerEnginePool.stopAll();
            // 立即停止接收新连接；已建立的 HTTP / WebSocket 连接会保留到现有任务排空。
            const closeServer = this.server
                ? new Promise((resolve, reject) => this.server.close(err => err ? reject(err) : resolve()))
                : Promise.resolve();
            await scorpio_ai_1.runtimeActivity.waitForIdle();
            Agenda_1.agendaStorePool.disposeAll();
            await ChannelManager_1.channelManager.dispose();
            PtyService_1.ptyService.dispose();
            await closeServer;
            await Database_1.database.sequelize.close();
            logger.info('All services stopped');
        }
        catch (e) {
            logger.error(`Shutdown error: ${e?.message ?? e}`);
        }
        LoggerService_1.log4js.shutdown(() => process.exit(0));
    }
    /** Build settings response with agents dynamically injected from directories */
    settingsWithAgents() {
        const agents = {};
        for (const a of Config_1.config.listAgents())
            agents[a.id] = a;
        return { ...Config_1.config.settings, agents, channelDefaults: Config_1.config.getChannelDefaults() };
    }
    async start() {
        // 环境变量端口覆盖（桌面启动器注入）优先；其次 dev 固定 5510 避开生产端口
        const port = (0, Config_1.envHttpPort)() ?? (Config_1.isDev ? 5510 : Config_1.config.getHttpPort());
        const app = (0, express_1.default)();
        app.use(express_1.default.json());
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
                    || (Config_1.isDev && origin === 'http://localhost:1520')) {
                    res.header('Access-Control-Allow-Origin', origin);
                    res.header('Access-Control-Allow-Methods', 'PATCH');
                }
            }
            res.header('Access-Control-Max-Age', '86400');
            if (req.method === 'OPTIONS') {
                res.sendStatus(200);
                return;
            }
            next();
        });
        // 静态文件
        app.use('/webui', express_1.default.static(path_1.default.resolve(__dirname, '../../webui')));
        app.use('/assets', express_1.default.static(Config_1.config.getConfigPath('assets', true)));
        app.get('/', (_req, res) => res.redirect('/webui/'));
        const outgoingDir = Config_1.config.getConfigPath('outgoing', true);
        const ctx = {
            settingsWithAgents: () => this.settingsWithAgents(),
            shutdown: () => this.shutdown(),
        };
        // 注册顺序与原 HttpServer 内部 registerXxxRoutes 调用顺序保持一致；
        // settings.ts 注册 agents、channels 和 sessions 的路由。
        system_1.systemRoutes.register(app, ctx);
        settings_1.settingsRoutes.register(app, ctx);
        filesystem_1.filesystemRoutes.register(app, ctx);
        mcp_1.mcpRoutes.register(app, ctx);
        skills_1.skillRoutes.register(app, ctx);
        prompts_1.promptRoutes.register(app, ctx);
        data_1.dataRoutes.register(app, ctx);
        agendas_1.agendaRoutes.register(app, ctx);
        memories_1.memoryRoutes.register(app, ctx);
        logs_1.logRoutes.register(app, ctx);
        users_1.userRoutes.register(app, ctx);
        chat_1.chatRoutes.register(app, ctx);
        app.get('/api/pty/shells', (0, utils_1.api)(() => (0, PtyService_1.listShells)()));
        // HTTP + WebSocket 服务：把 ws 升级路径与 web channel 运行时交给 WebService，
        // 然后注册到 channelManager，让消息出路与 dispose 生命周期与其他 channel 对齐
        const server = this.server = http_1.default.createServer(app);
        WebService_1.webService.attach(server, outgoingDir);
        PtyService_1.ptyService.attach(server);
        ChannelManager_1.channelManager.registerService(shared_1.WEB_CHANNEL_ID, WebService_1.webService);
        // 桌面启动器等场景可通过 SBOT_HTTP_HOST 限定绑定地址；默认不传，保持绑全部网卡
        const host = process.env.SBOT_HTTP_HOST || undefined;
        server.listen(port, host, () => {
            logger.info(`HTTP server started, admin UI available at: http://127.0.0.1:${port}`);
        });
    }
}
exports.httpServer = new HttpServer();
