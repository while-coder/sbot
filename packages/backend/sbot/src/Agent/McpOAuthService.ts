import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
    beginMcpOAuth, oauthUrl, type MCPServerConfig, type OAuthClientProvider,
    type OAuthClientInformationMixed, type OAuthDiscoveryState, type OAuthTokens,
} from "scorpio.ai";
import { config } from "../Core/Config";

export const mcpOAuthPath = "/api/mcp-oauth";
export const mcpOAuthCallbackPath = "/oauth/callback";
const flowLifetime = 10 * 60_000;

function oauthConfig(entry: MCPServerConfig | undefined) {
    if (entry && "url" in entry && entry.oauth && (entry.transport ?? entry.type ?? "http") === "http") return entry;
}

type Grant = {
    id: string;
    url: string;
    redirectUri: string;
    client: OAuthClientInformationMixed;
    discovery?: OAuthDiscoveryState;
    tokens: OAuthTokens;
};

type Flow = {
    key: string;
    launchId: string;
    agentId: string | undefined;
    serverId: string;
    expires: number;
    url: string;
    redirectUri: string;
    authorizationUrl?: URL;
    browserId?: string;
    finish?: (code: string) => Promise<void>;
    client?: OAuthClientInformationMixed;
    discovery?: OAuthDiscoveryState;
    tokens?: OAuthTokens;
    consumed?: boolean;
};

class McpOAuthService {
    private readonly flows = new Map<string, Flow>();

    private key(agentId: string | undefined, serverId: string) {
        return createHash("sha256").update(JSON.stringify([agentId, serverId])).digest("hex");
    }

    private entry(agentId: string | undefined, serverId: string) {
        const servers = agentId === undefined ? config.getGlobalMcpServers() : config.getAgentMcpServers(agentId);
        return oauthConfig(servers[serverId]);
    }

    private grantPath(agentId: string | undefined, key: string, create = false) {
        const root = config.getConfigPath(".");
        const directory = agentId === undefined ? path.join(root, "mcp-oauth") : path.join(root, "agents", agentId, "mcp-oauth");
        if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        return path.join(directory, `${key}.json`);
    }

    private read(agentId: string | undefined, key: string): Grant | undefined {
        try {
            return JSON.parse(fs.readFileSync(this.grantPath(agentId, key), "utf8"));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
    }

    private save(agentId: string | undefined, key: string, grant: Grant) {
        const file = this.grantPath(agentId, key, true);
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporary, JSON.stringify(grant), { mode: 0o600, flag: "wx" });
            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    authorized(agentId: string | undefined, serverId: string, entry: MCPServerConfig) {
        const target = oauthConfig(entry);
        return Boolean(target && this.read(agentId, this.key(agentId, serverId))?.url === target.url);
    }

    clear(agentId: string | undefined, serverId: string) {
        const key = this.key(agentId, serverId);
        for (const [state, flow] of this.flows) {
            if (flow.key === key) this.flows.delete(state);
        }
        fs.rmSync(this.grantPath(agentId, key), { force: true });
    }

    provider(agentId: string | undefined, serverId: string): OAuthClientProvider | undefined {
        const entry = this.entry(agentId, serverId);
        if (!entry) return;
        const key = this.key(agentId, serverId);
        const grant = this.read(agentId, key);
        if (!grant || grant.url !== entry.url) return;
        const current = () => {
            const latest = this.read(agentId, key);
            if (latest?.id !== grant.id || this.entry(agentId, serverId)?.url !== grant.url) {
                throw new Error("MCP OAuth authorization has changed");
            }
            return latest;
        };
        return {
            redirectUrl: grant.redirectUri,
            clientMetadata: this.metadata(grant.redirectUri),
            clientInformation: () => current().client,
            discoveryState: () => current().discovery,
            saveDiscoveryState: discovery => this.save(agentId, key, { ...current(), discovery }),
            tokens: () => current().tokens,
            saveTokens: tokens => {
                const active = current();
                this.save(agentId, key, { ...active, tokens: { ...tokens, refresh_token: tokens.refresh_token ?? active.tokens.refresh_token } });
            },
            redirectToAuthorization: () => { throw new Error("Renew OAuth authorization in MCP settings"); },
            saveCodeVerifier: () => {},
            codeVerifier: () => { throw new Error("OAuth browser authorization is required"); },
        };
    }

    async start(agentId: string | undefined, serverId: string) {
        if (agentId !== undefined) config.getAgent(agentId);
        const entry = this.entry(agentId, serverId);
        if (!entry) throw new Error("Enable OAuth for a Streamable HTTP MCP server first");
        const origin = config.settings.httpUrl ? config.getHttpUrl() : config.localApiOrigin;
        if (!origin) throw new Error("The sbot HTTP address is unavailable");
        const redirectUri = oauthUrl(new URL(mcpOAuthCallbackPath, origin)).href;
        const state = randomUUID();
        const key = this.key(agentId, serverId);
        for (const [existingState, flow] of this.flows) {
            if (flow.expires <= Date.now() || flow.key === key) this.flows.delete(existingState);
        }
        const flow: Flow = {
            key, agentId, serverId, url: entry.url, redirectUri, expires: Date.now() + flowLifetime, launchId: randomUUID(),
        };
        this.flows.set(state, flow);
        let verifier: string | undefined;
        const provider: OAuthClientProvider = {
            redirectUrl: redirectUri,
            clientMetadata: this.metadata(redirectUri),
            state: () => state,
            clientInformation: () => flow.client,
            saveClientInformation: client => { flow.client = client; },
            discoveryState: () => flow.discovery,
            saveDiscoveryState: discovery => { flow.discovery = discovery; },
            tokens: () => flow.tokens,
            saveTokens: tokens => { flow.tokens = tokens; },
            redirectToAuthorization: url => { flow.authorizationUrl = oauthUrl(url); },
            saveCodeVerifier: value => { verifier = value; },
            codeVerifier: () => {
                if (!verifier) throw new Error("Missing MCP OAuth code verifier");
                return verifier;
            },
        };
        try {
            flow.finish = await beginMcpOAuth(entry.url, entry.headers, provider);
            if (!flow.authorizationUrl || this.flows.get(state) !== flow) {
                throw new Error("MCP server did not request OAuth authorization");
            }
            return { url: new URL(`${mcpOAuthPath}/launch/${flow.launchId}`, origin).href };
        } catch {
            this.flows.delete(state);
            throw new Error("Could not start MCP OAuth. Check the URL and the server's OAuth discovery and client registration settings.");
        }
    }

    launch(launchId: string) {
        for (const [state, flow] of this.flows) {
            if (flow.launchId !== launchId || flow.consumed || flow.expires <= Date.now() || !flow.authorizationUrl) continue;
            flow.browserId ??= randomUUID();
            return { state, browserId: flow.browserId, url: flow.authorizationUrl.href, secure: flow.redirectUri.startsWith("https:") };
        }
    }

    async complete(state: string, browserId: string, code: string | undefined, issuer: unknown) {
        const flow = this.flows.get(state);
        if (!flow?.finish || flow.browserId !== browserId || flow.consumed || flow.expires <= Date.now()) {
            throw new Error("Invalid or expired OAuth request");
        }
        flow.consumed = true;
        try {
            if (!code || this.entry(flow.agentId, flow.serverId)?.url !== flow.url) throw new Error("OAuth cancelled");
            const metadata = flow.discovery?.authorizationServerMetadata;
            const expectedIssuer = metadata?.issuer ?? flow.discovery?.authorizationServerUrl;
            const requiresIssuer = metadata && "authorization_response_iss_parameter_supported" in metadata
                && metadata.authorization_response_iss_parameter_supported === true;
            if ((issuer !== undefined || requiresIssuer)
                && (typeof issuer !== "string" || issuer !== expectedIssuer)) {
                throw new Error("Invalid OAuth response issuer");
            }
            await flow.finish(code);
            if (this.flows.get(state) !== flow || this.entry(flow.agentId, flow.serverId)?.url !== flow.url
                || !flow.tokens || !flow.client) throw new Error("MCP OAuth authorization did not complete");
            this.save(flow.agentId, flow.key, {
                id: state, url: flow.url, redirectUri: flow.redirectUri, tokens: flow.tokens,
                client: flow.client, discovery: flow.discovery,
            });
            return flow.agentId;
        } finally {
            this.flows.delete(state);
        }
    }

    private metadata(redirectUri: string) {
        return {
            client_name: "sbot",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        };
    }
}

export const mcpOAuth = new McpOAuthService();
