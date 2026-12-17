"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentRunner = void 0;
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const fs_1 = require("fs");
const scorpio_ai_1 = require("scorpio.ai");
const agent_agenda_1 = require("agent.agenda");
const agent_memory_1 = require("agent.memory");
const PromptLoader_1 = require("../Core/PromptLoader");
const Config_1 = require("../Core/Config");
const WorkspaceContext_1 = require("../Core/WorkspaceContext");
const AgentFactory_1 = require("./AgentFactory");
const LoggerService_1 = require("../Core/LoggerService");
const SessionManager_1 = require("../Session/SessionManager");
const SaverPool_1 = require("./SaverPool");
const Agenda_1 = require("../Agenda");
const MemoryServicePool_1 = require("../Memory/MemoryServicePool");
class AgentRunner {
    static async run(options) {
        if (scorpio_ai_1.runtimeActivity.isStopping) {
            throw new Error("Service is shutting down; new agent tasks are not accepted");
        }
        return scorpio_ai_1.runtimeActivity.track(this.runInternal(options));
    }
    static async runInternal(options) {
        const { query, callbacks, agentId, saverId, threadId, dbSessionId, extraInfo, channelPrompt, agentTools } = options;
        if (!agentId.trim())
            throw new Error("agent not specified");
        if (!saverId.trim())
            throw new Error("saver not specified");
        if (!threadId.trim())
            throw new Error("threadId not specified");
        const useSbotRuntime = Config_1.config.getAgent(agentId).type !== Config_1.AgentMode.CodexCli;
        const signal = SessionManager_1.sessionManager.getOrCreate(threadId).signal;
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const assetsDir = Config_1.config.getConfigPath('assets', true);
        // assetsDir 整体挂在 /assets 下（见 HttpServer），所以其下任意文件的链接
        // = assetsUrl + '/' + 文件相对 assetsDir 的路径。这是唯一的链接推导规则：
        // 工作目录内外的产出同样适用，不再单独给工作目录一个 URL 前缀（两个前缀会让
        // Agent 拿工作目录的前缀去套工作目录外的文件，算出打不开的链接）。
        const assetsUrl = options.relativeAssetLinks ? '/assets' : `${Config_1.config.getHttpUrl()}/assets`;
        // Agent 始终需要一个实际工作目录。没有显式 workPath 时，文件产出仍按 thread
        // 隔离在 assets/threadId；Memory 则统一绑定固定的 ~/.sbot/workspace，避免普通
        // Web 对话没有 workspace scope、所有新记忆都被迫落进 global。
        const configuredWorkPath = options.workPath?.trim() || undefined;
        const existingWorkPath = configuredWorkPath && (0, fs_1.existsSync)(configuredWorkPath)
            ? configuredWorkPath
            : undefined;
        const memoryWorkPath = existingWorkPath ?? Config_1.config.getConfigPath('workspace', true);
        const workPath = existingWorkPath ?? path_1.default.join(assetsDir, threadId);
        if (!(0, fs_1.existsSync)(workPath))
            (0, fs_1.mkdirSync)(workPath, { recursive: true });
        /** 静态 system prompts（可缓存）：instruction → environment → channel */
        const extraPrompts = useSbotRuntime ? [
            (0, PromptLoader_1.loadPrompt)('system/instruction.txt'),
            (0, PromptLoader_1.loadPrompt)('system/environment.txt', {
                timezone,
                os: `${os_1.default.type()} ${os_1.default.release()} (${os_1.default.platform()})`,
                assetsDir,
                assetsUrl,
                workPath,
            }),
            ...(channelPrompt?.trim() ? [channelPrompt] : []),
        ] : [];
        /** 动态 system prompts（每次请求变化，不可缓存） */
        const dynamicPrompts = useSbotRuntime ? [
            AgentRunner.createCurrentTimePrompt(timezone),
            ...(extraInfo?.trim() ? [extraInfo] : []),
        ] : [];
        // 目录级上下文自动发现（SBOT.md / AGENTS.md 等），可由 profile/channel 配置关闭
        if (useSbotRuntime && !options.disableWorkspaceContext) {
            const contextFiles = (0, WorkspaceContext_1.loadWorkspaceContext)(workPath, Config_1.config.settings.contextFileNames);
            if (contextFiles.length > 0) {
                const contextContent = contextFiles
                    .map(c => `<workspace-context source="${c.path}">\n${c.content}\n</workspace-context>`)
                    .join('\n');
                dynamicPrompts.push(contextContent);
            }
        }
        const container = new scorpio_ai_1.ServiceContainer();
        container.registerInstance(scorpio_ai_1.ILoggerService, { getLogger: (name) => LoggerService_1.LoggerService.getLogger(name) });
        // SingleAgentService 将它放入 AgentPluginContext，供需要会话归属的插件使用。
        const channelSessionId = parseInt(dbSessionId, 10) || 0;
        container.registerInstance(scorpio_ai_1.T_ChannelSessionId, channelSessionId);
        let memoryLease = null;
        let agendaLease = null;
        let agent;
        let saverHandle;
        try {
            if (useSbotRuntime) {
                memoryLease = AgentRunner.registerMemoryPlugin(container, options.memoryId, memoryWorkPath);
                agendaLease = AgentRunner.registerAgendaPlugin(container, options.agendaId);
            }
            saverHandle = await SaverPool_1.SaverPool.getInstance().acquire(saverId, threadId);
            container.registerInstance(scorpio_ai_1.IAgentSaverService, saverHandle.saver);
            agent = await AgentFactory_1.AgentFactory.create({
                agentId,
                container,
                extraPrompts,
                dynamicPrompts,
                agentTools,
                dbSessionId,
                workPath,
                disableWorkspaceSkills: options.disableWorkspaceSkills,
                disableWorkspaceMcp: options.disableWorkspaceMcp,
            });
            await agent.stream(query, callbacks, signal);
        }
        finally {
            await agent?.dispose();
            memoryLease?.release();
            agendaLease?.release();
            await saverHandle?.release();
        }
    }
    static createCurrentTimePrompt(timezone) {
        return [
            '<current-time>',
            `Current local time: ${scorpio_ai_1.TimeUtils.formatLocalDateTime(timezone)}`,
            '</current-time>',
        ].join('\n');
    }
    /** Memory capability plugin 注册；lease 与 pool acquire 的 scoped 引用配对。 */
    static registerMemoryPlugin(container, memoryId, workPath) {
        if (!memoryId)
            return null;
        const profileConfig = Config_1.config.getMemoryProfile(memoryId);
        if (!profileConfig?.enabled)
            return null;
        const lease = new agent_memory_1.MemoryPluginLease(MemoryServicePool_1.memoryServicePool.acquire(memoryId, workPath));
        AgentRunner.registerAgentPlugin(container, lease.plugin);
        return lease;
    }
    /**
     * Agenda capability plugin 注册（pool 单例 + refCount）。命中启用的 profile 才注册。
     * lease 由 run finally 释放；Agent 只通过 IAgentPlugin 消费能力，不感知 AgendaService。
     */
    static registerAgendaPlugin(container, agendaId) {
        if (!agendaId)
            return null;
        const profileConfig = Config_1.config.getAgendaProfile(agendaId);
        if (!profileConfig?.enabled)
            return null;
        const lease = new agent_agenda_1.AgendaPluginLease(Agenda_1.agendaServicePool.acquire(agendaId));
        AgentRunner.registerAgentPlugin(container, lease.plugin);
        return lease;
    }
    /** 追加一个 capability，保留本轮已经注册的其他插件。 */
    static registerAgentPlugin(container, plugin) {
        const existing = container.isRegistered(scorpio_ai_1.IAgentPlugin)
            ? container.resolve(scorpio_ai_1.IAgentPlugin)
            : [];
        container.registerInstance(scorpio_ai_1.IAgentPlugin, [
            ...existing.filter(item => item.name !== plugin.name),
            plugin,
        ]);
    }
}
exports.AgentRunner = AgentRunner;
