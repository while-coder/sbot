import os from 'os';
import path from 'path';
import { existsSync, mkdirSync } from 'fs';
import { type AgentTool } from "scorpio.ai";
import {
    ServiceContainer,
    IAgentCallback,
    ILoggerService,
    IAgentSaverService,
    IAgentPlugin,
    T_ChannelSessionId,
    TimeUtils,
    ToolApproval,
    type MessageContent,
    runtimeActivity,
} from "scorpio.ai";
import { AgendaPluginLease } from "agent.agenda";
import { MemoryPluginLease } from "agent.memory";
import { loadPrompt } from "../Core/PromptLoader";
import { AgentMode, config } from "../Core/Config";
import { loadWorkspaceContext } from "../Core/WorkspaceContext";

import { AgentFactory } from "./AgentFactory";
import { LoggerService } from "../Core/LoggerService";
import { sessionManager, type LocalWebTurn } from "../Session/SessionManager";
import { SaverPool } from "./SaverPool";
import { agendaServicePool } from "../Agenda";
import { memoryServicePool } from "../Memory/MemoryServicePool";
import { createChannelFiles } from "../Channel/ChannelFiles";
import { createChannelTool } from "../Channel/ChannelTool";
import { channelManager } from "../Channel/ChannelManager";
import { createFeishuDirectory } from "../Feishu/FeishuDirectory";
import { createFeishuTools } from "../Feishu/FeishuTools";

export interface AgentRunOptions {
    /** 用户输入的消息 */
    query: MessageContent;
    /** Agent 运行期间的消息回调（流式输出、工具调用确认等） */
    callbacks: IAgentCallback;
    /** 要运行的 Agent 配置 ID */
    agentId: string;
    /** 历史记录存储器配置 ID */
    saverId: string;
    /** 会话唯一标识，同时用作 saver threadId 和 session 管理 key */
    threadId: string;
    /** 注入 environment 块的额外信息（用户信息等特定渠道独有字段） */
    extraInfo: string;
    /** Channel 维度静态 prompt（输出介质/格式硬约束）；同一 channel type 每条消息一致，可走 system prompt 缓存 */
    channelPrompt?: string;
    /** 内置聊天客户端在渲染时按当前连接补全资源地址。 */
    relativeAssetLinks: boolean;
    /** Agent 文件操作根目录，不传则默认为 assets/{threadId} */
    workPath?: string;
    /** 关闭工作目录上下文文件（SBOT.md / AGENTS.md 等）的自动注入 */
    disableWorkspaceContext?: boolean;
    /** 关闭工作目录 .skills/ 子目录下 skill 的自动导入 */
    disableWorkspaceSkills?: boolean;
    /** 关闭工作目录 .mcp.json 中 MCP server 的自动导入 */
    disableWorkspaceMcp?: boolean;
    /** 动态注册到 Agent 的工具列表 */
    agentTools?: AgentTool[];
    localTools?: { turn: LocalWebTurn; whitelist?: string[]; timeoutMs: number };
    /** 归属会话 DB 主键（channel_session.id） */
    dbSessionId: string;
    /** memoryProfiles 中的 UUID；空表示不启用 memory */
    memoryId?: string | null;
    /** agendaProfiles 中的 UUID；空表示不启用 agenda */
    agendaId?: string | null;
}

export class AgentRunner {
    static async run(options: AgentRunOptions): Promise<void> {
        if (runtimeActivity.isStopping) {
            throw new Error("Service is shutting down; new agent tasks are not accepted");
        }
        return runtimeActivity.track(this.runInternal(options));
    }

    private static async runInternal(options: AgentRunOptions): Promise<void> {
        const { query, callbacks, agentId, saverId, threadId, dbSessionId, extraInfo, channelPrompt, agentTools } = options;
        if (!agentId.trim())   throw new Error("agent not specified");
        if (!saverId.trim())   throw new Error("saver not specified");
        if (!threadId.trim())  throw new Error("threadId not specified");

        const useSbotRuntime = config.getAgent(agentId).type !== AgentMode.CodexCli;
        const session = sessionManager.getOrCreate(threadId);
        const signal = session.signal;
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const assetsDir = config.getConfigPath('assets', true);
        // assetsDir 整体挂在 /assets 下（见 HttpServer），所以其下任意文件的链接
        // = assetsUrl + '/' + 文件相对 assetsDir 的路径。这是唯一的链接推导规则：
        // 工作目录内外的产出同样适用，不再单独给工作目录一个 URL 前缀（两个前缀会让
        // Agent 拿工作目录的前缀去套工作目录外的文件，算出打不开的链接）。
        const assetsUrl = options.relativeAssetLinks ? '/assets' : `${config.getHttpUrl()}/assets`;
        // Agent 始终需要一个实际工作目录。没有显式 workPath 时，文件产出仍按 thread
        // 隔离在 assets/threadId；Memory 则统一绑定固定的 ~/.sbot/workspace，避免普通
        // Web 对话没有 workspace scope、所有新记忆都被迫落进 global。
        const configuredWorkPath = options.workPath?.trim() || undefined;
        const existingWorkPath = configuredWorkPath && existsSync(configuredWorkPath)
            ? configuredWorkPath
            : undefined;
        const memoryWorkPath = existingWorkPath ?? config.getConfigPath('workspace', true);
        const workPath = existingWorkPath ?? path.join(assetsDir, threadId);
        if (!existsSync(workPath)) mkdirSync(workPath, { recursive: true });

        /** 静态 system prompts（可缓存）：instruction → environment → channel */
        const extraPrompts: string[] = useSbotRuntime ? [
            loadPrompt('system/instruction.txt'),
            loadPrompt('system/environment.txt', {
                timezone,
                os: `${os.type()} ${os.release()} (${os.platform()})`,
                assetsDir,
                assetsUrl,
                workPath,
                userSkillsDir: config.getSkillsPath(),
            }),
            ...(channelPrompt?.trim() ? [channelPrompt] : []),
        ] : [];

        /** 动态 system prompts（每次请求变化，不可缓存） */
        const dynamicPrompts: string[] = useSbotRuntime ? [
            AgentRunner.createCurrentTimePrompt(timezone),
            ...(config.localApiOrigin ? [
                `<sbot-session>${JSON.stringify({ apiOrigin: config.localApiOrigin, dbSessionId, agentId })}</sbot-session>`,
            ] : []),
            ...(extraInfo?.trim() ? [extraInfo] : []),
        ] : [];

        // 目录级上下文自动发现（SBOT.md / AGENTS.md 等），可由 profile/channel 配置关闭
        if (useSbotRuntime && !options.disableWorkspaceContext) {
            const contextFiles = loadWorkspaceContext(workPath, config.settings.contextFileNames);
            if (contextFiles.length > 0) {
                const contextContent = contextFiles
                    .map(c => `<workspace-context source="${c.path}">\n${c.content}\n</workspace-context>`)
                    .join('\n');
                dynamicPrompts.push(contextContent);
            }
        }

        const container = new ServiceContainer();
        container.registerInstance(ILoggerService, { getLogger: (name: string) => LoggerService.getLogger(name) });
        // SingleAgentService 将它放入 AgentPluginContext，供需要会话归属的插件使用。
        const channelSessionId = parseInt(dbSessionId, 10) || 0;
        container.registerInstance(T_ChannelSessionId, channelSessionId);

        let memoryLease: MemoryPluginLease | null = null;
        let agendaLease: AgendaPluginLease | null = null;
        let agent: Awaited<ReturnType<typeof AgentFactory.create>> | undefined;
        let saverHandle: Awaited<ReturnType<ReturnType<typeof SaverPool.getInstance>['acquire']>> | undefined;
        try {
            if (useSbotRuntime) {
                memoryLease = AgentRunner.registerMemoryPlugin(container, options.memoryId, memoryWorkPath);
                agendaLease = AgentRunner.registerAgendaPlugin(container, options.agendaId);
            }
            saverHandle = await SaverPool.getInstance().acquire(saverId, threadId);
            container.registerInstance(IAgentSaverService, saverHandle.saver);

            let turnCallbacks = callbacks;
            let turnTools = agentTools;
            const localTools = useSbotRuntime ? options.localTools : undefined;
            if (localTools && !localTools.turn.connection.aborted) {
                const { turn, whitelist, timeoutMs } = localTools;
                const attachmentDir = config.getSaverThreadDir(saverId, threadId);
                const files = createChannelFiles(workPath, attachmentDir, saverHandle.saver);
                const messaging = channelManager.createMessaging(createFeishuDirectory(turn.account));
                const channel = createChannelTool(messaging, turn.connection, files);
                const feishu = turn.account && createFeishuTools(
                    turn.account, workPath, attachmentDir, saverHandle.saver, turn.connection,
                );
                const tools = [channel.tool, ...(feishu?.tools ?? [])];
                const enabled = whitelist ? tools.filter(tool => whitelist.includes(tool.name)) : tools;
                if (enabled.length) {
                    const user = turn.account?.account;
                    if (user) {
                        const info = JSON.stringify({ name: user.name, open_id: user.openId }).replaceAll('<', '\\u003c');
                        dynamicPrompts.push(`<current-feishu-user>${info}</current-feishu-user>`);
                    }
                    turnTools = [...(agentTools ?? []), ...enabled];
                    const names = new Set(enabled.map(tool => tool.name));
                    turnCallbacks = {
                        ...callbacks,
                        async executeTool(call, toolSignal) {
                            if (names.has(call.name)) {
                                let preview;
                                try {
                                    preview = call.name === channel.tool.name
                                        ? await channel.approvalPreview(call)
                                        : await feishu?.approvalPreview(call);
                                } catch {
                                    return ToolApproval.Deny;
                                }
                                // Sending to a channel or as the authorized user always needs a fresh decision.
                                if (preview) return turn.approve(session, preview, timeoutMs, toolSignal);
                            }
                            return callbacks.executeTool?.(call, toolSignal) ?? ToolApproval.Allow;
                        },
                    };
                }
            }
            agent = await AgentFactory.create({
                agentId,
                container,
                extraPrompts,
                dynamicPrompts,
                agentTools: turnTools,
                dbSessionId,
                workPath,
                disableWorkspaceSkills: options.disableWorkspaceSkills,
                disableWorkspaceMcp: options.disableWorkspaceMcp,
            });
            await agent.stream(query, turnCallbacks, signal);
        } finally {
            await agent?.dispose();
            memoryLease?.release();
            agendaLease?.release();
            await saverHandle?.release();
        }
    }

    private static createCurrentTimePrompt(timezone: string): string {
        return [
            '<current-time>',
            `Current local time: ${TimeUtils.formatLocalDateTime(timezone)}`,
            '</current-time>',
        ].join('\n');
    }

    /** Memory capability plugin 注册；lease 与 pool acquire 的 scoped 引用配对。 */
    private static registerMemoryPlugin(
        container: ServiceContainer,
        memoryId: string | null | undefined,
        workPath: string,
    ): MemoryPluginLease | null {
        if (!memoryId) return null;
        const profileConfig = config.getMemoryProfile(memoryId);
        if (!profileConfig?.enabled) return null;
        const lease = new MemoryPluginLease(memoryServicePool.acquire(memoryId, workPath));
        AgentRunner.registerAgentPlugin(container, lease.plugin);
        return lease;
    }

    /**
     * Agenda capability plugin 注册（pool 单例 + refCount）。命中启用的 profile 才注册。
     * lease 由 run finally 释放；Agent 只通过 IAgentPlugin 消费能力，不感知 AgendaService。
     */
    private static registerAgendaPlugin(
        container: ServiceContainer,
        agendaId: string | null | undefined,
    ): AgendaPluginLease | null {
        if (!agendaId) return null;
        const profileConfig = config.getAgendaProfile(agendaId);
        if (!profileConfig?.enabled) return null;
        const lease = new AgendaPluginLease(agendaServicePool.acquire(agendaId));
        AgentRunner.registerAgentPlugin(container, lease.plugin);
        return lease;
    }

    /** 追加一个 capability，保留本轮已经注册的其他插件。 */
    private static registerAgentPlugin(container: ServiceContainer, plugin: IAgentPlugin): void {
        const existing = container.isRegistered(IAgentPlugin)
            ? container.resolve<IAgentPlugin[]>(IAgentPlugin)
            : [];
        container.registerInstance(IAgentPlugin, [
            ...existing.filter(item => item.name !== plugin.name),
            plugin,
        ]);
    }
}
