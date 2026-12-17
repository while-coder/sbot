"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentFactory = void 0;
const scorpio_ai_1 = require("scorpio.ai");
const scorpio_ai_2 = require("scorpio.ai");
const agent_skill_1 = require("agent.skill");
const path_1 = __importDefault(require("path"));
const Config_1 = require("../Core/Config");
const PromptLoader_1 = require("../Core/PromptLoader");
const GlobalAgentToolService_1 = require("./GlobalAgentToolService");
const GlobalSkillService_1 = require("./GlobalSkillService");
const CodexCliService_1 = require("./CodexCliService");
/**
 * Agent 工厂
 * 根据 AgentEntry 配置创建对应的 Agent 服务
 */
class AgentFactory {
    static async create(options) {
        const { agentId, container, extraPrompts, dynamicPrompts, agentTools } = options;
        const agentEntry = Config_1.config.getAgent(agentId);
        (0, Config_1.assertAgentModeAvailable)(agentId, agentEntry.type);
        if (!container.isRegistered(scorpio_ai_1.IAgentSaverService))
            container.registerSingleton(scorpio_ai_1.IAgentSaverService, scorpio_ai_1.AgentMemorySaver);
        if (agentEntry.type === Config_1.AgentMode.CodexCli) {
            return new CodexCliService_1.CodexCliService(agentId, options.workPath ?? process.cwd(), container.resolve(scorpio_ai_1.IAgentSaverService));
        }
        const workspaceSkillPath = options.disableWorkspaceSkills ? undefined : options.workPath;
        const workspaceMcpPath = options.disableWorkspaceMcp ? undefined : options.workPath;
        const toolService = this.registerToolService(container, agentId, options.dbSessionId, agentEntry.mcp, agentEntry.mcpParams, agentTools, agentEntry.mcpExclude, workspaceMcpPath, options.workPath);
        if (toolService.getProviderNames().includes(GlobalAgentToolService_1.BuiltinProvider.Command)) {
            await this.registerSkillService(container, agentId, agentEntry.skills, workspaceSkillPath, agentEntry.skillsExclude);
        }
        const systemPrompts = [...extraPrompts];
        if (agentEntry.systemPrompt)
            systemPrompts.push(agentEntry.systemPrompt);
        if (dynamicPrompts && dynamicPrompts.length > 0) {
            container.registerInstance(scorpio_ai_2.T_DynamicSystemPrompts, dynamicPrompts);
        }
        const createAgentFn = (name, subContainer) => AgentFactory.create({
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
        return agentEntry.type === Config_1.AgentMode.ReAct
            ? this.createReAct(container, agentEntry, systemPrompts, createAgentFn, options.workPath)
            : this.createSingle(container, agentEntry, systemPrompts);
    }
    static async registerSkillService(container, agentName, skills, workPath, skillsExclude) {
        const promptOverrides = Config_1.config.getConfigPath('prompts', true);
        container.registerWithArgs(agent_skill_1.SkillService, {
            [agent_skill_1.T_SkillSystemPromptTemplate]: (0, agent_skill_1.loadSkillPrompt)('skills/system.txt', promptOverrides),
        });
        const skillService = container.resolve(agent_skill_1.SkillService);
        if (skills === '*') {
            const excludeSet = new Set(skillsExclude ?? []);
            if (excludeSet.size === 0) {
                for (const dir of Object.values((0, GlobalSkillService_1.getSkillsDirsMap)())) {
                    skillService.registerSkillsDir(dir);
                }
            }
            else {
                // 有排除项时逐个注册全局 skill，跳过被排除的（registerSkillsDir 是目录级，无法按名排除）
                for (const skill of GlobalSkillService_1.globalSkillService.getAllSkills()) {
                    if (excludeSet.has(skill.name))
                        continue;
                    skillService.registerSingleSkillDir(skill.path);
                }
            }
        }
        else if (skills && skills.length > 0) {
            const allGlobalSkills = GlobalSkillService_1.globalSkillService.getAllSkills();
            for (const name of skills) {
                const skill = allGlobalSkills.find(s => s.name === name);
                if (skill)
                    skillService.registerSingleSkillDir(skill.path);
            }
        }
        skillService.registerSkillsDir(Config_1.config.getAgentSkillsPath(agentName));
        // 工作目录级 skills 自动导入：<workPath>/.skills/ 下每个子目录视为一个 skill
        if (workPath) {
            skillService.registerSkillsDir(path_1.default.join(workPath, '.skills'));
        }
        const existingPlugins = container.isRegistered(scorpio_ai_2.IAgentPlugin)
            ? container.resolve(scorpio_ai_2.IAgentPlugin)
            : [];
        container.registerInstance(scorpio_ai_2.IAgentPlugin, [
            skillService,
            ...existingPlugins.filter(plugin => plugin.name !== skillService.name),
        ]);
    }
    static registerToolService(container, agentName, dbSessionId, mcp, mcpParams, agentTools, mcpExclude, workspaceMcpPath, workPath) {
        container.registerSingleton(scorpio_ai_2.IAgentToolService, scorpio_ai_2.AgentToolService);
        const toolService = container.resolve(scorpio_ai_2.IAgentToolService);
        const command = GlobalAgentToolService_1.BuiltinProvider.Command;
        const excluded = new Set(mcpExclude ?? []);
        if (mcp === '*' ? !excluded.has(command) : mcp?.includes(command)) {
            toolService.registerToolFactory(command, () => (0, GlobalAgentToolService_1.createBuiltinCommandTools)(`session:${dbSessionId}`, workPath, container.resolve(scorpio_ai_1.IAgentSaverService)));
        }
        if (mcp === '*' || mcp?.length) {
            toolService.registerToolFactory('__global_mcp__', async () => {
                const names = mcp === '*'
                    ? GlobalAgentToolService_1.globalAgentToolService.getProviderNames().filter(name => !excluded.has(name))
                    : mcp;
                const entries = names.filter(name => name !== command).map(name => ({ name, params: mcpParams?.[name] }));
                const results = await GlobalAgentToolService_1.globalAgentToolService.resolveProviders(entries);
                return [...results.values()].flatMap(result => result.tools);
            });
        }
        if (agentTools?.length) {
            toolService.registerToolFactory('__channel__', () => Promise.resolve(agentTools));
        }
        toolService.registerMcpServers(Config_1.config.getAgentMcpServers(agentName));
        // 工作目录级 MCP 自动导入：<workPath>/.mcp.json（最后注册，优先级最高）
        if (workspaceMcpPath) {
            const workspaceMcp = Config_1.config.getWorkspaceMcpServers(workspaceMcpPath);
            for (const cfg of Object.values(workspaceMcp)) {
                // stdio 型 server 未指定 cwd 时，默认以工作目录为 cwd
                const c = cfg;
                if (c.command && !c.cwd)
                    c.cwd = workspaceMcpPath;
            }
            toolService.registerMcpServers(workspaceMcp);
        }
        return toolService;
    }
    /**
     * 创建 Single Agent
     */
    static async createSingle(container, entry, systemPrompts) {
        container.registerWithArgs(scorpio_ai_1.IConversationCompactor, scorpio_ai_1.ConversationCompactor, {
            [scorpio_ai_1.T_SummaryModelService]: Config_1.config.getModelService(entry.compactModel || entry.model, true),
            [scorpio_ai_1.T_CompactPromptTemplate]: (0, PromptLoader_1.loadPrompt)('compact/instruction.txt'),
            [scorpio_ai_1.T_PostCompactMessageTemplate]: (0, PromptLoader_1.loadPrompt)('compact/post_message.txt'),
            [scorpio_ai_1.T_PostCompactContinuation]: (0, PromptLoader_1.loadPrompt)('compact/post_continuation.txt'),
        });
        container.registerWithArgs(scorpio_ai_1.SingleAgentService, {
            [scorpio_ai_1.IModelService]: Config_1.config.getModelService(entry.model, true),
            [scorpio_ai_2.T_StaticSystemPrompts]: systemPrompts,
            [scorpio_ai_1.T_ToolOverflowDir]: Config_1.config.getConfigPath("tool-overflow", true),
            ...(entry.modelCallTimeout != null && { [scorpio_ai_2.T_ModelCallTimeout]: entry.modelCallTimeout * 1000 }),
        });
        return container.resolve(scorpio_ai_1.SingleAgentService);
    }
    /**
     * 创建 ReAct Agent
     */
    static async createReAct(container, entry, systemPrompts, createAgentFn, workPath) {
        const agentSubNodes = entry.agents || [];
        if (agentSubNodes.length === 0) {
            throw new Error("ReAct mode: no sub-agents configured");
        }
        if (!entry.model) {
            throw new Error("ReAct mode: model not configured");
        }
        const enrichedSubNodes = agentSubNodes.map(node => {
            try {
                const target = Config_1.config.getAgent(node.id);
                return target.name ? { ...node, name: target.name } : node;
            }
            catch {
                return node;
            }
        });
        // 对齐 createSingle：注册 compactor（否则编排者历史永不压缩）与模型调用超时
        container.registerWithArgs(scorpio_ai_1.IConversationCompactor, scorpio_ai_1.ConversationCompactor, {
            [scorpio_ai_1.T_SummaryModelService]: Config_1.config.getModelService(entry.compactModel || entry.model, true),
            [scorpio_ai_1.T_CompactPromptTemplate]: (0, PromptLoader_1.loadPrompt)('compact/instruction.txt'),
            [scorpio_ai_1.T_PostCompactMessageTemplate]: (0, PromptLoader_1.loadPrompt)('compact/post_message.txt'),
            [scorpio_ai_1.T_PostCompactContinuation]: (0, PromptLoader_1.loadPrompt)('compact/post_continuation.txt'),
        });
        container.registerWithArgs(scorpio_ai_2.ReActAgentService, {
            [scorpio_ai_2.T_AgentSubNodes]: enrichedSubNodes,
            [scorpio_ai_2.T_CreateAgent]: createAgentFn,
            [scorpio_ai_2.T_ThinkModelService]: Config_1.config.getModelService(entry.model, true),
            [scorpio_ai_2.T_StaticSystemPrompts]: systemPrompts,
            [scorpio_ai_1.T_ToolOverflowDir]: Config_1.config.getConfigPath("tool-overflow", true),
            [scorpio_ai_2.T_ReactSystemPromptTemplate]: (0, PromptLoader_1.loadPrompt)('agent/react_system.txt'),
            [scorpio_ai_2.T_ReactSubNodePrompt]: (0, PromptLoader_1.loadPrompt)('agent/react_subnode.txt'),
            ...(workPath ? { [scorpio_ai_2.T_ReActWorkPath]: workPath } : {}),
            ...(entry.modelCallTimeout != null && { [scorpio_ai_2.T_ModelCallTimeout]: entry.modelCallTimeout * 1000 }),
        });
        return container.resolve(scorpio_ai_2.ReActAgentService);
    }
}
exports.AgentFactory = AgentFactory;
