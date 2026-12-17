"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveAgentMcp = resolveAgentMcp;
exports.resolveAgentSkills = resolveAgentSkills;
const Config_1 = require("../../Core/Config");
const GlobalAgentToolService_1 = require("../../Agent/GlobalAgentToolService");
const GlobalSkillService_1 = require("../../Agent/GlobalSkillService");
/** 全部可见 mcp provider（内置 + 全局），带 id 用于按 agent.mcp 过滤 */
function listGlobalMcps() {
    return [
        ...Object.values(GlobalAgentToolService_1.BuiltinProvider).map(n => ({
            id: n,
            name: n,
            description: GlobalAgentToolService_1.globalAgentToolService.getProviderDescription(n) || '',
        })),
        ...Object.entries(Config_1.config.getGlobalMcpServers()).map(([id, s]) => ({
            id,
            name: s.name || id,
            description: s.description || '',
        })),
    ];
}
/** 解析某 agent 实际可用的 mcp providers（内置/全局按 mcp 字段过滤 + 专属 servers）。 */
function resolveAgentMcp(agentId) {
    let agent;
    try {
        agent = Config_1.config.getAgent(agentId);
    }
    catch {
        return [];
    }
    if (agent.type === Config_1.AgentMode.CodexCli)
        return [];
    const mcp = agent?.mcp;
    const all = listGlobalMcps();
    const exclude = new Set(Array.isArray(agent?.mcpExclude) ? agent.mcpExclude : []);
    const globals = mcp === '*'
        ? all.filter(m => !exclude.has(m.id))
        : (mcp || [])
            .map(id => all.find(m => m.id === id))
            .filter((m) => !!m);
    const servers = Object.entries(Config_1.config.getAgentMcpServers(agentId)).map(([id, s]) => ({
        id, name: s.name || id, description: s.description || '',
    }));
    return [...globals, ...servers].map(({ name, description }) => ({ name, description }));
}
/** 解析某 agent 实际可用的 skills（按 skills 字段过滤）。 */
function resolveAgentSkills(agentId) {
    let agent;
    try {
        agent = Config_1.config.getAgent(agentId);
    }
    catch {
        return [];
    }
    if (agent.type === Config_1.AgentMode.CodexCli)
        return [];
    const skills = agent?.skills;
    const all = GlobalSkillService_1.globalSkillService.getAllSkills();
    const exclude = new Set(Array.isArray(agent?.skillsExclude) ? agent.skillsExclude : []);
    const matched = skills === '*'
        ? all.filter((s) => !exclude.has(s.name))
        : (skills || [])
            .map(n => all.find((s) => s.name === n))
            .filter((s) => !!s);
    return matched.map((s) => ({ name: s.name, description: s.description || '' }));
}
