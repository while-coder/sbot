import {
    AgentServiceBase, SingleAgentService,
    IModelService,
    IAgentSaverService, AgentMemorySaver,
    ConversationCompactor, IConversationCompactor, T_SummaryModelService,
    T_CompactPromptTemplate, T_PostCompactMessageTemplate, T_PostCompactContinuation,
    T_ToolOverflowDir,
} from "scorpio.ai";
import {
    IAgentToolService, AgentToolService,
    IAgentPlugin,
    ServiceContainer, T_StaticSystemPrompts, T_DynamicSystemPrompts,
    ReActAgentService, T_AgentSubNodes, T_CreateAgent, T_ThinkModelService,
    T_ReactSystemPromptTemplate, T_ReactSubNodePrompt, T_ReActWorkPath,
    T_ModelCallTimeout,
    type CreateAgentFn,
} from "scorpio.ai";
import {
    SkillService,
    T_SkillSystemPromptTemplate,
    loadSkillPrompt,
} from "agent.skill";
import { mcpOAuth } from "./McpOAuthService.js";
import path from "path";
import { type AgentTool } from "scorpio.ai";
import { config, AgentMode, assertAgentModeAvailable, SingleAgentEntry, ReactAgentEntry } from "../Core/Config";
import { loadPrompt } from "../Core/PromptLoader";
import { createBuiltinCommandTools, globalAgentToolService, BuiltinProvider } from "./GlobalAgentToolService";
import { globalSkillService, getSkillsDirsMap } from "./GlobalSkillService";
import { CodexCliService } from "./CodexCliService";


export interface AgentCreateOptions {
    /** 要创建的 Agent 配置 ID */
    agentId: string;
    /** 当前请求的 DI 容器 */
    container: ServiceContainer;
    /** 注入到 system prompt 的额外上下文片段（静态，可缓存） */
    extraPrompts: string[];
    /** 每次请求变化的动态 system prompt（如 currentTime），不可缓存 */
    dynamicPrompts?: string[];
    /** 归属会话 DB 主键（channel_session.id），用于绑定 agenda 等会话工具 */
    dbSessionId: string;
    /** 动态注册到 Agent 的工具列表 */
    agentTools?: AgentTool[];
    /** Agent 文件操作根目录 */
    workPath?: string;
    /** 关闭工作目录 .skills/ 子目录下 skill 的自动导入 */
    disableWorkspaceSkills?: boolean;
    /** 关闭工作目录 .mcp.json 中 MCP server 的自动导入 */
    disableWorkspaceMcp?: boolean;
}

/**
 * Agent 工厂
 * 根据 AgentEntry 配置创建对应的 Agent 服务
 */
export class AgentFactory {

    static async create(options: AgentCreateOptions): Promise<AgentServiceBase> {
        const { agentId, container, extraPrompts, dynamicPrompts, agentTools } = options;
        const agentEntry = config.getAgent(agentId);
        assertAgentModeAvailable(agentId, agentEntry.type);

        if (!container.isRegistered(IAgentSaverService)) container.registerSingleton(IAgentSaverService, AgentMemorySaver);
        if (agentEntry.type === AgentMode.CodexCli) {
            return new CodexCliService(
                agentId, options.workPath ?? process.cwd(), container.resolve(IAgentSaverService), agentEntry.codexModel,
            );
        }
        const workspaceSkillPath = options.disableWorkspaceSkills ? undefined : options.workPath;
        const workspaceMcpPath = options.disableWorkspaceMcp ? undefined : options.workPath;
        const toolService = this.registerToolService(container, agentId, options.dbSessionId, agentEntry.mcp, agentEntry.mcpParams, agentTools, agentEntry.mcpExclude, workspaceMcpPath, options.workPath);
        if (toolService.getProviderNames().includes(BuiltinProvider.Command)) {
            await this.registerSkillService(container, agentId, agentEntry.skills, workspaceSkillPath, agentEntry.skillsExclude);
        }

        const systemPrompts = [...extraPrompts];
        if (agentEntry.systemPrompt) systemPrompts.push(agentEntry.systemPrompt);

        if (dynamicPrompts && dynamicPrompts.length > 0) {
            container.registerInstance(T_DynamicSystemPrompts, dynamicPrompts);
        }

        const createAgentFn: CreateAgentFn = (name, subContainer) =>
            AgentFactory.create({
                agentId: name,
                container: subContainer,
                extraPrompts,
                dynamicPrompts,
                agentTools,
                dbSessionId: options.dbSessionId,
                workPath: options.workPath,
                disableWorkspaceSkills: options.disableWorkspaceSkills,
                disableWorkspaceMcp: options.disableWorkspaceMcp,
            });

        return agentEntry.type === AgentMode.ReAct
            ? this.createReAct(container, agentEntry, systemPrompts, createAgentFn, options.workPath)
            : this.createSingle(container, agentEntry, systemPrompts);
    }

    private static async registerSkillService(
        container: ServiceContainer,
        agentName: string,
        skills?: string[] | '*',
        workPath?: string,
        skillsExclude?: string[],
    ): Promise<void> {
        const promptOverrides = config.getConfigPath('prompts', true);
        container.registerWithArgs(SkillService, {
            [T_SkillSystemPromptTemplate]: loadSkillPrompt('skills/system.txt', promptOverrides),
        });
        const skillService = container.resolve(SkillService);
        if (skills === '*') {
            const excludeSet = new Set(skillsExclude ?? []);
            if (excludeSet.size === 0) {
                for (const dir of Object.values(getSkillsDirsMap())) {
                    skillService.registerSkillsDir(dir);
                }
            } else {
                // 有排除项时逐个注册全局 skill，跳过被排除的（registerSkillsDir 是目录级，无法按名排除）
                for (const skill of globalSkillService.getAllSkills()) {
                    if (excludeSet.has(skill.name)) continue;
                    skillService.registerSingleSkillDir(skill.path);
                }
            }
        } else if (skills && skills.length > 0) {
            const allGlobalSkills = globalSkillService.getAllSkills();
            for (const name of skills) {
                const skill = allGlobalSkills.find(s => s.name === name);
                if (skill) skillService.registerSingleSkillDir(skill.path);
            }
        }
        skillService.registerSkillsDir(config.getAgentSkillsPath(agentName));
        // 工作目录级 skills 自动导入：<workPath>/.skills/ 下每个子目录视为一个 skill
        if (workPath) {
            skillService.registerSkillsDir(path.join(workPath, '.skills'));
        }

        const existingPlugins = container.isRegistered(IAgentPlugin)
            ? container.resolve<IAgentPlugin[]>(IAgentPlugin)
            : [];
        container.registerInstance(IAgentPlugin, [
            skillService,
            ...existingPlugins.filter(plugin => plugin.name !== skillService.name),
        ]);
    }

    private static registerToolService(
        container: ServiceContainer,
        agentName: string,
        dbSessionId: string,
        mcp?: string[] | '*',
        mcpParams?: Record<string, Record<string, any>>,
        agentTools?: AgentTool[],
        mcpExclude?: string[],
        workspaceMcpPath?: string,
        workPath?: string,
    ): AgentToolService {
        container.registerSingleton(IAgentToolService, AgentToolService);
        const toolService = container.resolve<AgentToolService>(IAgentToolService);

        const command = BuiltinProvider.Command;
        const excluded = new Set(mcpExclude ?? []);
        if (mcp === '*' ? !excluded.has(command) : mcp?.includes(command)) {
            toolService.registerToolFactory(command, () => createBuiltinCommandTools(
                `session:${dbSessionId}`, workPath, container.resolve<IAgentSaverService>(IAgentSaverService),
            ));
        }

        if (mcp === '*' || mcp?.length) {
            toolService.registerToolFactory('__global_mcp__', async () => {
                const names = mcp === '*'
                    ? globalAgentToolService.getProviderNames().filter(name => !excluded.has(name))
                    : mcp;
                const entries = names.filter(name => name !== command).map(name => ({ name, params: mcpParams?.[name] }));
                const results = await globalAgentToolService.resolveProviders(entries);
                return [...results.values()].flatMap(result => result.tools);
            });
        }

        if (agentTools?.length) {
            toolService.registerToolFactory('__channel__', () => Promise.resolve(agentTools));
        }

        toolService.registerMcpServers(config.getAgentMcpServers(agentName), undefined, id => mcpOAuth.provider(agentName, id));

        // 工作目录级 MCP 自动导入：<workPath>/.mcp.json（最后注册，优先级最高）
        if (workspaceMcpPath) {
            const workspaceMcp = config.getWorkspaceMcpServers(workspaceMcpPath);
            for (const cfg of Object.values(workspaceMcp)) {
                // stdio 型 server 未指定 cwd 时，默认以工作目录为 cwd
                const c = cfg as any;
                if (c.command && !c.cwd) c.cwd = workspaceMcpPath;
            }
            toolService.registerMcpServers(workspaceMcp);
        }
        return toolService;
    }

    /**
     * 创建 Single Agent
     */
    private static async createSingle(
        container: ServiceContainer,
        entry: SingleAgentEntry,
        systemPrompts: string[],
    ): Promise<AgentServiceBase> {

        container.registerWithArgs(IConversationCompactor, ConversationCompactor, {
            [T_SummaryModelService]: config.getModelService(entry.compactModel || entry.model, true),
            [T_CompactPromptTemplate]: loadPrompt('compact/instruction.txt'),
            [T_PostCompactMessageTemplate]: loadPrompt('compact/post_message.txt'),
            [T_PostCompactContinuation]: loadPrompt('compact/post_continuation.txt'),
        });

        container.registerWithArgs(SingleAgentService, {
            [IModelService]: config.getModelService(entry.model, true),
            [T_StaticSystemPrompts]: systemPrompts,
            [T_ToolOverflowDir]: config.getConfigPath("tool-overflow", true),
            ...(entry.modelCallTimeout != null && { [T_ModelCallTimeout]: entry.modelCallTimeout * 1000 }),
        });
        return container.resolve(SingleAgentService);
    }

    /**
     * 创建 ReAct Agent
     */
    private static async createReAct(
        container: ServiceContainer,
        entry: ReactAgentEntry,
        systemPrompts: string[],
        createAgentFn: CreateAgentFn,
        workPath?: string,
    ): Promise<AgentServiceBase> {
        const agentSubNodes = entry.agents || [];
        if (agentSubNodes.length === 0) {
            throw new Error("ReAct mode: no sub-agents configured");
        }
        if (!entry.model) {
            throw new Error("ReAct mode: model not configured");
        }

        const enrichedSubNodes = agentSubNodes.map(node => {
            try {
                const target = config.getAgent(node.id);
                return target.name ? { ...node, name: target.name } : node;
            } catch {
                return node;
            }
        });

        // 对齐 createSingle：注册 compactor（否则编排者历史永不压缩）与模型调用超时
        container.registerWithArgs(IConversationCompactor, ConversationCompactor, {
            [T_SummaryModelService]: config.getModelService(entry.compactModel || entry.model, true),
            [T_CompactPromptTemplate]: loadPrompt('compact/instruction.txt'),
            [T_PostCompactMessageTemplate]: loadPrompt('compact/post_message.txt'),
            [T_PostCompactContinuation]: loadPrompt('compact/post_continuation.txt'),
        });

        container.registerWithArgs(ReActAgentService, {
            [T_AgentSubNodes]: enrichedSubNodes,
            [T_CreateAgent]: createAgentFn,
            [T_ThinkModelService]: config.getModelService(entry.model, true),
            [T_StaticSystemPrompts]: systemPrompts,
            [T_ToolOverflowDir]: config.getConfigPath("tool-overflow", true),
            [T_ReactSystemPromptTemplate]: loadPrompt('agent/react_system.txt'),
            [T_ReactSubNodePrompt]: loadPrompt('agent/react_subnode.txt'),
            ...(workPath ? { [T_ReActWorkPath]: workPath } : {}),
            ...(entry.modelCallTimeout != null && { [T_ModelCallTimeout]: entry.modelCallTimeout * 1000 }),
        });
        return container.resolve(ReActAgentService);
    }
}
