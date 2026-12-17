"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mcpRoutes = exports.McpRoutes = void 0;
const crypto_1 = require("crypto");
const scorpio_ai_1 = require("scorpio.ai");
const Config_1 = require("../../Core/Config");
const GlobalAgentToolService_1 = require("../../Agent/GlobalAgentToolService");
const utils_1 = require("../../utils");
class McpRoutes {
    listGlobalMcps() {
        return [
            ...Object.values(GlobalAgentToolService_1.BuiltinProvider).map(n => ({
                id: n, name: n,
                description: GlobalAgentToolService_1.globalAgentToolService.getProviderDescription(n) || '',
                source: '内置',
            })),
            ...Object.entries(Config_1.config.getGlobalMcpServers()).map(([id, s]) => ({
                ...s, id,
                name: s.name || id,
                description: s.description || '',
                source: '全局',
            })),
        ];
    }
    listAgentMcp(agentName) {
        let agent;
        try {
            agent = Config_1.config.getAgent(agentName);
        }
        catch { /* not found */ }
        const mcp = agent?.mcp;
        const allGlobals = this.listGlobalMcps();
        const excluded = new Set(agent?.mcpExclude ?? []);
        const globals = mcp === '*'
            ? allGlobals.filter(m => !excluded.has(m.id))
            : (mcp || [])
                .map(id => allGlobals.find(m => m.id === id))
                .filter((m) => !!m);
        const servers = Object.entries(Config_1.config.getAgentMcpServers(agentName)).map(([id, s]) => ({
            ...s, id,
            name: s.name || id,
            description: s.description || '',
            source: '专属',
        }));
        return { globals, servers };
    }
    register(app, _ctx) {
        // ── 全局 MCP ──
        app.get('/api/mcp', (0, utils_1.api)(() => this.listGlobalMcps()));
        app.post('/api/mcp', (0, utils_1.api)(req => {
            const servers = Config_1.config.getGlobalMcpServers();
            let id = (0, crypto_1.randomUUID)();
            while (servers[id])
                id = (0, crypto_1.randomUUID)();
            servers[id] = req.body;
            Config_1.config.saveMcpServers(servers);
            (0, GlobalAgentToolService_1.refreshGlobalAgentToolService)();
            return this.listGlobalMcps();
        }));
        app.put('/api/mcp/:id', (0, utils_1.api)(req => {
            const id = req.params.id;
            const servers = Config_1.config.getGlobalMcpServers();
            if (!servers[id])
                (0, utils_1.throwBad)(`MCP "${id}" not found`);
            servers[id] = req.body;
            Config_1.config.saveMcpServers(servers);
            (0, GlobalAgentToolService_1.refreshGlobalAgentToolService)();
            return this.listGlobalMcps();
        }));
        app.delete('/api/mcp/:id', (0, utils_1.api)(req => {
            const id = req.params.id;
            const servers = Config_1.config.getGlobalMcpServers();
            delete servers[id];
            Config_1.config.saveMcpServers(servers);
            (0, GlobalAgentToolService_1.refreshGlobalAgentToolService)();
            return this.listGlobalMcps();
        }));
        app.get('/api/mcp/:id/details', (0, utils_1.api)(async (req) => {
            const id = req.params.id;
            const results = await GlobalAgentToolService_1.globalAgentToolService.getProviderResultsByName([id]);
            const r = results.get(id);
            return {
                tools: (r?.tools ?? []).map((t) => ({ name: t.name, description: t.description, parameters: (0, utils_1.toJsonSchema)(t.schema) })),
            };
        }));
        // ── Agent MCP ──
        app.get('/api/agents/:name/mcp', (0, utils_1.api)(req => this.listAgentMcp(req.params.name)));
        app.post('/api/agents/:name/mcp', (0, utils_1.api)(req => {
            const agentName = req.params.name;
            const servers = Config_1.config.getAgentMcpServers(agentName);
            let id = (0, crypto_1.randomUUID)();
            while (servers[id])
                id = (0, crypto_1.randomUUID)();
            servers[id] = req.body;
            Config_1.config.saveAgentMcpServers(agentName, servers);
            return this.listAgentMcp(agentName);
        }));
        app.put('/api/agents/:name/mcp/:id', (0, utils_1.api)(req => {
            const agentName = req.params.name;
            const id = req.params.id;
            const servers = Config_1.config.getAgentMcpServers(agentName);
            if (!servers[id])
                (0, utils_1.throwBad)(`Agent MCP "${id}" not found`);
            servers[id] = req.body;
            Config_1.config.saveAgentMcpServers(agentName, servers);
            return this.listAgentMcp(agentName);
        }));
        app.delete('/api/agents/:name/mcp/:id', (0, utils_1.api)(req => {
            const agentName = req.params.name;
            const id = req.params.id;
            const servers = Config_1.config.getAgentMcpServers(agentName);
            delete servers[id];
            Config_1.config.saveAgentMcpServers(agentName, servers);
            return this.listAgentMcp(agentName);
        }));
        app.get('/api/agents/:name/mcp/:id/details', (0, utils_1.api)(async (req) => {
            const agentName = req.params.name;
            const id = req.params.id;
            const servers = Config_1.config.getAgentMcpServers(agentName);
            if (!servers[id]) {
                const e = new Error(`Agent MCP "${id}" not found`);
                e.status = 404;
                throw e;
            }
            const toolService = new scorpio_ai_1.AgentToolService();
            toolService.registerMcpServers(servers);
            const results = await toolService.getProviderResultsByName([id]);
            const r = results.get(id);
            return {
                tools: (r?.tools ?? []).map((t) => ({ name: t.name, description: t.description, parameters: (0, utils_1.toJsonSchema)(t.schema) })),
            };
        }));
    }
}
exports.McpRoutes = McpRoutes;
exports.mcpRoutes = new McpRoutes();
