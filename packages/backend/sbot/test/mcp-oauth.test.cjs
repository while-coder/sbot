const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');

test('MCP OAuth discovers a server, binds the callback, and refreshes tools access', async t => {
    const temporaryHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sbot-mcp-oauth-'));
    t.after(() => fs.rmSync(temporaryHome, { recursive: true, force: true }));
    const home = os.homedir;
    let config;
    try {
        os.homedir = () => temporaryHome;
        ({ config } = require('../dist/dist/Core/Config.js'));
    } finally {
        os.homedir = home;
    }
    const { mcpRoutes } = require('../dist/dist/Server/routes/mcp.js');
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    mcpRoutes.register(app, {});
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    config.localApiOrigin = origin;
    const endpoint = origin + '/remote-mcp';
    let redirectUri;
    let challenge;
    let refreshes = 0;
    let accessToken = 'first-access-token';
    app.get('/.well-known/oauth-protected-resource/remote-mcp', (_req, res) => {
        res.json({ resource: endpoint, authorization_servers: [origin] });
    });
    app.get('/.well-known/oauth-authorization-server', (_req, res) => {
        res.json({
            issuer: origin, authorization_endpoint: origin + '/authorize',
            registration_endpoint: origin + '/register', token_endpoint: origin + '/token',
            response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
        });
    });
    app.post('/register', (req, res) => {
        assert.equal(req.get('X-MCP-Test'), undefined);
        [redirectUri] = req.body.redirect_uris;
        assert.equal(redirectUri, origin + '/oauth/callback');
        res.json({ ...req.body, client_id: 'test-client' });
    });
    app.post('/token', async (req, res) => {
        assert.equal(req.get('X-MCP-Test'), undefined);
        if (req.body.grant_type === 'refresh_token') {
            assert.equal(req.body.refresh_token, 'test-refresh-token');
            refreshes++;
            await new Promise(resolve => setTimeout(resolve, 25));
        } else {
            assert.equal(req.body.redirect_uri, redirectUri);
            assert.equal(req.body.code, 'test-code');
            assert.equal(createHash('sha256').update(req.body.code_verifier).digest('base64url'), challenge);
        }
        res.json({ access_token: accessToken, token_type: 'Bearer', refresh_token: 'test-refresh-token' });
    });
    app.post('/remote-mcp', (req, res) => {
        assert.equal(req.get('X-MCP-Test'), 'mcp-only');
        if (req.get('Authorization') !== `Bearer ${accessToken}`) {
            res.set('WWW-Authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/remote-mcp"`);
            res.sendStatus(401);
            return;
        }
        const { id, method, params } = req.body;
        if (id === undefined) { res.sendStatus(202); return; }
        const result = method === 'initialize'
            ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } }
            : { tools: [{ name: 'test_tool', inputSchema: { type: 'object' } }] };
        res.json({ jsonrpc: '2.0', id, result });
    });

    const api = async (url, method = 'GET', body) => {
        const response = await fetch(origin + url, {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const result = await response.json();
        assert.equal(result.success, true, JSON.stringify(result));
        return result.data;
    };

    config.saveAgent('oauth-test', { name: 'OAuth test', type: 'single' });
    for (const base of ['/api/mcp', '/api/agents/oauth-test/mcp']) {
        const isGlobal = base === '/api/mcp';
        const created = await api(base, 'POST', { name: 'oauth-demo', type: 'http', url: endpoint, oauth: true, headers: { 'X-MCP-Test': 'mcp-only' } });
        const item = (isGlobal ? created : created.servers).find(entry => entry.name === 'oauth-demo');
        assert.equal(item.oauthAuthorized, false);
        const { url } = await api(`${base}/${item.id}/oauth`, 'POST', {});
        const launch = await fetch(url, { redirect: 'manual' });
        assert.equal(launch.status, 302);
        assert.match(launch.headers.get('set-cookie'), /; Path=\/oauth\/callback;/);
        const cookie = launch.headers.get('set-cookie').split(';')[0];
        const authorization = new URL(launch.headers.get('location'));
        assert.equal(authorization.searchParams.get('redirect_uri'), redirectUri);
        assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
        challenge = authorization.searchParams.get('code_challenge');
        const callback = new URL(redirectUri);
        callback.search = new URLSearchParams({ state: authorization.searchParams.get('state'), code: 'test-code', iss: origin });
        assert.equal((await fetch(callback)).status, 400);
        assert.equal((await fetch(callback, { headers: { cookie } })).status, 200);
        assert.equal((await fetch(callback, { headers: { cookie } })).status, 400);

        const listed = await api(base);
        const saved = (isGlobal ? listed : listed.servers).find(entry => entry.id === item.id);
        assert.equal(saved.oauthAuthorized, true);
        assert.equal(JSON.stringify(listed).includes('test-refresh-token'), false);
        // An expired server token triggers SDK refresh during the next tool discovery.
        accessToken = isGlobal ? 'second-access-token' : 'third-access-token';
        const results = await Promise.all(Array.from({ length: 2 }, () => api(`${base}/${item.id}/details`)));
        for (const details of results) assert.deepEqual(details.tools.map(tool => tool.name), ['test_tool']);
        await api(`${base}/${item.id}`, 'DELETE');
    }
    assert.equal(refreshes, 2);
});
