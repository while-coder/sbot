import express from 'express';
import { randomUUID } from 'crypto';
import { AgentToolService, oauthUrl } from 'scorpio.ai';
import { config } from '../../Core/Config';
import { globalAgentToolService, refreshGlobalAgentToolService, BuiltinProvider } from '../../Agent/GlobalAgentToolService';
import { api, throwBad, toJsonSchema } from '../../utils';
import type { RouteContext } from './types';
import { mcpOAuth, mcpOAuthCallbackPath, mcpOAuthPath } from '../../Agent/McpOAuthService';

function validateOAuthConfig(entry: any) {
    if (!entry?.oauth) return;
    if (entry.oauth !== true || (entry.transport ?? entry.type) !== 'http' || typeof entry.url !== 'string' || entry.command) {
        throwBad('OAuth requires a Streamable HTTP MCP server');
    }
    try {
        oauthUrl(entry.url);
    } catch {
        throwBad('OAuth requires an HTTPS or loopback HTTP endpoint');
    }
}

function sameOAuthTarget(previous: any, next: any) {
    return previous?.oauth === true && next?.oauth === true && previous.url === next.url;
}

export class McpRoutes {
    private listGlobalMcps() {
        return [
            ...Object.values(BuiltinProvider).map(n => ({
                id: n, name: n,
                description: globalAgentToolService.getProviderDescription(n) || '',
                source: '内置',
            })),
            ...Object.entries(config.getGlobalMcpServers()).map(([id, s]) => ({
                ...s, id,
                name: s.name || id,
                description: s.description || '',
                source: '全局',
                oauthAuthorized: mcpOAuth.authorized(undefined, id, s),
            })),
        ];
    }

    private listAgentMcp(agentName: string) {
        let agent: any;
        try { agent = config.getAgent(agentName); } catch { /* not found */ }
        const mcp = agent?.mcp;
        const allGlobals = this.listGlobalMcps();
        const excluded = new Set<string>(agent?.mcpExclude ?? []);
        const globals = mcp === '*'
            ? allGlobals.filter(m => !excluded.has(m.id))
            : ((mcp as string[]) || [])
                .map(id => allGlobals.find(m => m.id === id))
                .filter((m): m is NonNullable<typeof m> => !!m);
        const servers = Object.entries(config.getAgentMcpServers(agentName)).map(([id, s]) => ({
            ...s, id,
            name: s.name || id,
            description: s.description || '',
            source: '专属',
            oauthAuthorized: mcpOAuth.authorized(agentName, id, s),
        }));
        return { globals, servers };
    }

    register(app: express.Application, _ctx: RouteContext): void {
        app.post('/api/mcp/:id/oauth', api(req => mcpOAuth.start(undefined, req.params.id as string)));
        app.post('/api/agents/:name/mcp/:id/oauth', api(req => mcpOAuth.start(req.params.name as string, req.params.id as string)));
        app.get(`${mcpOAuthPath}/launch/:state`, (req, res) => {
            const authorization = mcpOAuth.launch(req.params.state as string);
            res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
            if (!authorization) { res.status(400).type('text').send('OAuth request expired.'); return; }
            res.cookie(`sbot_mcp_${authorization.state}`, authorization.browserId, {
                httpOnly: true, sameSite: 'lax', secure: authorization.secure,
                maxAge: 600_000, path: mcpOAuthCallbackPath,
            });
            res.redirect(authorization.url);
        });
        app.get(mcpOAuthCallbackPath, async (req, res) => {
            const { state, code, error, iss } = req.query;
            res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).type('text');
            if (typeof state !== 'string' || !/^[a-f0-9-]{36}$/.test(state)) {
                res.status(400).send('Invalid OAuth request.');
                return;
            }
            const cookieName = `sbot_mcp_${state}`;
            const browserId = req.headers.cookie?.split(';').map(part => part.trim())
                .find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
            if (!browserId) { res.status(400).send('Invalid OAuth request.'); return; }
            res.clearCookie(cookieName, { path: mcpOAuthCallbackPath });
            try {
                const agentId = await mcpOAuth.complete(state, browserId, !error && typeof code === 'string' ? code : undefined, iss);
                if (agentId === undefined) refreshGlobalAgentToolService();
                res.send('MCP authorization complete. Return to sbot to check the tools. / MCP 授权完成，请返回 sbot 查看工具。');
            } catch {
                res.status(400).send('MCP authorization failed or expired. Start again from sbot. / MCP 授权失败或已过期，请返回 sbot 重试。');
            }
        });

        // ── 全局 MCP ──
        app.get('/api/mcp', api(() => this.listGlobalMcps()));

        app.post('/api/mcp', api(req => {
            validateOAuthConfig(req.body);
            const servers = config.getGlobalMcpServers();
            let id = randomUUID();
            while (servers[id]) id = randomUUID();
            servers[id] = req.body;
            config.saveMcpServers(servers);
            refreshGlobalAgentToolService();
            return this.listGlobalMcps();
        }));

        app.put('/api/mcp/:id', api(req => {
            validateOAuthConfig(req.body);
            const id = req.params.id as string;
            const servers = config.getGlobalMcpServers();
            if (!servers[id]) throwBad(`MCP "${id}" not found`);
            if (servers[id].oauth && !sameOAuthTarget(servers[id], req.body)) mcpOAuth.clear(undefined, id);
            servers[id] = req.body;
            config.saveMcpServers(servers);
            refreshGlobalAgentToolService();
            return this.listGlobalMcps();
        }));

        app.delete('/api/mcp/:id', api(req => {
            const id = req.params.id as string;
            const servers = config.getGlobalMcpServers();
            if (servers[id]?.oauth) mcpOAuth.clear(undefined, id);
            delete servers[id];
            config.saveMcpServers(servers);
            refreshGlobalAgentToolService();
            return this.listGlobalMcps();
        }));

        app.get('/api/mcp/:id/details', api(async req => {
            const id = req.params.id as string;
            const results = await globalAgentToolService.getProviderResultsByName([id]);
            const r = results.get(id);
            if (!r && config.getGlobalMcpServers()[id]?.oauth) throwBad('MCP connection failed. Check OAuth authorization and the server URL.');
            return {
                tools: (r?.tools ?? []).map((t: any) => ({ name: t.name, description: t.description, parameters: toJsonSchema(t.schema) })),
            };
        }));

        // ── Agent MCP ──
        app.get('/api/agents/:name/mcp', api(req =>
            this.listAgentMcp(req.params.name as string)
        ));

        app.post('/api/agents/:name/mcp', api(req => {
            validateOAuthConfig(req.body);
            const agentName = req.params.name as string;
            const servers = config.getAgentMcpServers(agentName);
            let id = randomUUID();
            while (servers[id]) id = randomUUID();
            servers[id] = req.body;
            config.saveAgentMcpServers(agentName, servers);
            return this.listAgentMcp(agentName);
        }));

        app.put('/api/agents/:name/mcp/:id', api(req => {
            validateOAuthConfig(req.body);
            const agentName = req.params.name as string;
            const id = req.params.id as string;
            const servers = config.getAgentMcpServers(agentName);
            if (!servers[id]) throwBad(`Agent MCP "${id}" not found`);
            if (servers[id].oauth && !sameOAuthTarget(servers[id], req.body)) mcpOAuth.clear(agentName, id);
            servers[id] = req.body;
            config.saveAgentMcpServers(agentName, servers);
            return this.listAgentMcp(agentName);
        }));

        app.delete('/api/agents/:name/mcp/:id', api(req => {
            const agentName = req.params.name as string;
            const id = req.params.id as string;
            const servers = config.getAgentMcpServers(agentName);
            if (servers[id]?.oauth) mcpOAuth.clear(agentName, id);
            delete servers[id];
            config.saveAgentMcpServers(agentName, servers);
            return this.listAgentMcp(agentName);
        }));

        app.get('/api/agents/:name/mcp/:id/details', api(async req => {
            const agentName = req.params.name as string;
            const id = req.params.id as string;
            const servers = config.getAgentMcpServers(agentName);
            if (!servers[id]) {
                const e: any = new Error(`Agent MCP "${id}" not found`); e.status = 404; throw e;
            }
            const toolService = new AgentToolService();
            toolService.registerMcpServers({ [id]: servers[id] }, undefined, serverId => mcpOAuth.provider(agentName, serverId));
            try {
                const results = await toolService.getProviderResultsByName([id]);
                const r = results.get(id);
                if (!r && servers[id].oauth) throwBad('MCP connection failed. Check OAuth authorization and the server URL.');
                return {
                    tools: (r?.tools ?? []).map((t: any) => ({ name: t.name, description: t.description, parameters: toJsonSchema(t.schema) })),
                };
            } finally {
                toolService.reset();
            }
        }));
    }
}

export const mcpRoutes = new McpRoutes();
