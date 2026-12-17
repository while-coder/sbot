#!/usr/bin/env node
"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("fs"));
if (fs.existsSync(__filename + ".map"))
    process.setSourceMapsEnabled?.(true);
const node_module_1 = require("node:module");
const commander_1 = require("commander");
const child_process_1 = require("child_process");
const shared_1 = require("@sbot/shared");
const Config_1 = require("./Core/Config");
const commands_1 = require("./Cli/commands");
const ProcessLog_1 = require("./Cli/ProcessLog");
// V8 编译缓存（node >= 22.1）：二次启动免重复解析编译模块，显著缩短冷启动；
// 缓存按文件内容与 node 版本自动失效。放最前，让后续所有动态 import 都吃到缓存
try {
    (0, node_module_1.enableCompileCache)(Config_1.config.getConfigPath("cache/compile", true));
}
catch { }
const program = new commander_1.Command();
program
    .name('sbot')
    .description(Config_1.config.pkg.description)
    .option('-v, --version', '显示版本号并检查更新')
    .option('-p, --port <port>', 'HTTP server port')
    .option('-d, --daemon', '后台运行');
(0, commands_1.registerCommands)(program);
// 默认行为：启动服务
program
    .action(async (options) => {
    if (options.version) {
        const currentVer = Config_1.config.pkg.version;
        console.log(`sbot v${currentVer}`);
        try {
            const release = await (0, shared_1.fetchLatestRelease)();
            if (release && (0, shared_1.compareSemver)(currentVer, release.tag) < 0) {
                console.log(`最新版: ${release.tag}, 可通过 sbot update 升级`);
            }
            else if (release) {
                console.log('已是最新版本');
            }
        }
        catch { }
        return;
    }
    if (options.daemon) {
        const args = process.argv.slice(2).filter(a => a !== '-d' && a !== '--daemon');
        const child = (0, child_process_1.spawn)(process.execPath, [__filename, ...args], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
        });
        child.unref();
        console.log(`sbot 已在后台启动 (PID: ${child.pid})`);
        return;
    }
    if (options.port) {
        (0, commands_1.applyPort)(options.port, msg => console.warn(msg));
    }
    (0, ProcessLog_1.initializeProcessLog)();
    await main();
});
program.parseAsync(process.argv);
async function main() {
    // 延迟加载重模块，避免 CLI 子命令（stop/status/port）承担启动开销
    const { LoggerService, log4js } = await Promise.resolve().then(() => __importStar(require("./Core/LoggerService")));
    const { setMaxImageSize } = await Promise.resolve().then(() => __importStar(require("scorpio.ai")));
    const { database } = await Promise.resolve().then(() => __importStar(require("./Core/Database")));
    const { channelManager } = await Promise.resolve().then(() => __importStar(require("./Channel/ChannelManager")));
    const { httpServer } = await Promise.resolve().then(() => __importStar(require("./Server/HttpServer")));
    const { initGlobalAgentToolService } = await Promise.resolve().then(() => __importStar(require("./Agent/GlobalAgentToolService")));
    const { initGlobalSkillService } = await Promise.resolve().then(() => __importStar(require("./Agent/GlobalSkillService")));
    const { agendaTriggerEnginePool, agendaStartupExtractAll } = await Promise.resolve().then(() => __importStar(require("./Agenda")));
    const { startupExtractAll: memoryStartupExtractAll } = await Promise.resolve().then(() => __importStar(require("./Memory/MemoryServicePool")));
    const { sweepStale: scratchpadSweepStale, SCRATCHPAD_TTL_MS } = await Promise.resolve().then(() => __importStar(require("agent.scratchpad")));
    const logger = LoggerService.getLogger('index.ts');
    logger.info("=========================Starting===========================");
    const shutdownForSignal = (signal) => {
        (0, ProcessLog_1.setProcessExitReason)(`signal_${signal}`, true);
        logger.info(`Shutdown requested via ${signal}`);
        void httpServer.shutdown();
    };
    try {
        process.on('uncaughtException', function (err, origin) {
            logger.error(`Uncaught exception: ${err?.stack}\n${origin}`);
        });
        process.once('SIGINT', () => shutdownForSignal('SIGINT'));
        process.once('SIGTERM', () => shutdownForSignal('SIGTERM'));
        if (process.platform !== 'win32') {
            process.once('SIGHUP', () => shutdownForSignal('SIGHUP'));
        }
        // 执行启动命令
        const cmds = Config_1.config.settings.startupCommands;
        if (cmds?.length) {
            for (let i = 0; i < cmds.length; i++) {
                const cmd = cmds[i];
                const preview = cmd.includes('\n') ? cmd.split('\n')[0] + '...' : cmd;
                logger.info(`Startup command [${i + 1}/${cmds.length}]: ${preview}`);
                try {
                    (0, child_process_1.execSync)(cmd, { stdio: 'inherit', windowsHide: true });
                }
                catch (e) {
                    logger.error(`Startup command [${i + 1}] failed: ${e?.message ?? e}`);
                }
            }
        }
        setMaxImageSize(Config_1.config.settings.maxImageSize);
        await database.init();
        Config_1.config.initializeDefaults();
        initGlobalAgentToolService();
        initGlobalSkillService();
        // 先开 HTTP 端口（桌面启动器/webui 以端口就绪为启动完成信号），
        // channel/agenda/memory 等重初始化放到之后，缩短启动等待
        await httpServer.start();
        await channelManager.init();
        await agendaTriggerEnginePool.startAll();
        memoryStartupExtractAll();
        agendaStartupExtractAll();
        // 会话黑板 TTL 清扫：删除钩子竞态产生的孤儿文件由启动时兜底
        scratchpadSweepStale(Config_1.config.getScratchpadDir(), SCRATCHPAD_TTL_MS);
        logger.info("=========================Started successfully=============");
    }
    catch (e) {
        (0, ProcessLog_1.setProcessExitReason)("startup_failure", false);
        logger.error("=========================Startup failed==================");
        if (e instanceof Error) {
            logger.error(`Error: ${e.message}`);
            logger.error(`Config file path: ${Config_1.config.getConfigPath("settings.json")}`);
            logger.error("Please check the configuration file and restart with correct settings");
        }
        else {
            logger.error("Unknown error:", e);
        }
        logger.error("=============================================================");
        log4js.shutdown(() => {
            process.exit(1);
        });
    }
}
