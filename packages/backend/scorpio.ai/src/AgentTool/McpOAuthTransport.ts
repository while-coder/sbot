import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type { OAuthClientProvider, OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
export type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

const refreshRequests = new Map<string, Promise<Response>>();

async function fetchOAuthEndpoint(target: URL, init?: RequestInit): Promise<Response> {
    const options: RequestInit = { ...init, redirect: "error", signal: init?.signal ?? AbortSignal.timeout(30_000) };
    const body = init?.body;
    if (!(body instanceof URLSearchParams) || body.get("grant_type") !== "refresh_token") return fetch(target, options);

    // Independent Agent runs can share a grant. Send a rotating refresh token only once
    // when the SDK attempts the same refresh concurrently.
    const key = JSON.stringify([target.href, new Headers(init?.headers).get("authorization"), body.toString()]);
    const pending = refreshRequests.get(key);
    if (pending) return (await pending).clone();
    const request = fetch(target, options);
    refreshRequests.set(key, request);
    try {
        return (await request).clone();
    } finally {
        refreshRequests.delete(key);
    }
}

export function oauthUrl(value: string | URL): URL {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) {
        throw new Error("OAuth endpoints require HTTPS or loopback HTTP");
    }
    return url;
}

export function createMcpOAuthTransport(
    url: string,
    headers: Record<string, string> | undefined,
    authProvider: OAuthClientProvider,
) {
    const endpoint = oauthUrl(url);
    const mcpHeaders = new Headers(headers);
    mcpHeaders.delete("authorization");
    return new StreamableHTTPClientTransport(endpoint, {
        authProvider,
        fetch: (input, init) => {
            const target = oauthUrl(input instanceof Request ? input.url : input);
            if (target.href !== endpoint.href) return fetchOAuthEndpoint(target, init);
            const requestHeaders = new Headers(mcpHeaders);
            new Headers(init?.headers).forEach((value, name) => requestHeaders.set(name, value));
            return fetch(target, { ...init, headers: requestHeaders, redirect: "error" });
        },
    });
}

export async function beginMcpOAuth(
    url: string,
    headers: Record<string, string> | undefined,
    provider: OAuthClientProvider,
) {
    const transport = createMcpOAuthTransport(url, headers, provider);
    const client = new Client({ name: "sbot", version: "1.0.0" });
    try {
        await client.connect(transport, { signal: AbortSignal.timeout(30_000) });
    } catch (error) {
        if (!(error instanceof UnauthorizedError)) throw error;
    } finally {
        await transport.close();
    }
    return (code: string) => transport.finishAuth(code);
}
