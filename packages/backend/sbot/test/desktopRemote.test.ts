import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { DesktopRemote } from '../src/Server/DesktopRemote';

test('Desktop LAN login, socket revocation and local-only settings', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sbot-test-'));
    const file = join(dir, 'remote.json');
    const app = express();
    app.use(express.json());
    const local = http.createServer(app);
    const remote = new DesktopRemote(file, local);
    const ws = new WebSocketServer({ server: local });
    t.after(() => {
        remote.close();
        ws.close();
        local.close();
        rmSync(dir, { recursive: true, force: true });
    });
    remote.register(app);
    app.get('/api/settings', (_, res) => res.json({ ok: true }));
    app.get('/assets/example', (_, res) => res.send('example'));
    local.listen(0, '127.0.0.1');
    await once(local, 'listening');
    const route = 'http://127.0.0.1:' + (local.address() as { port: number }).port + '/desktop/remote';
    const headers = { Origin: 'http://tauri.localhost', 'Content-Type': 'application/json' };
    const status = await (await fetch(route, { headers })).json();
    assert.equal(status.enabled, false);
    assert.equal((await fetch(route)).status, 403);
    const host = status.addresses[0];
    if (!host) return t.skip('No private IPv4 interface');
    const probe = http.createServer().listen(0, '0.0.0.0');
    await once(probe, 'listening');
    const port = (probe.address() as { port: number }).port;
    const save = (enabled: boolean, password = '') => fetch(route, {
        headers, method: 'PUT', body: JSON.stringify({ enabled, port, password }),
    });
    assert.equal((await save(true, 'test passphrase')).status, 400);
    probe.close();
    await once(probe, 'close');
    assert.equal((await save(true)).status, 400);
    assert.equal((await save(true, 'test passphrase')).status, 200);
    assert.ok(!readFileSync(file, 'utf8').includes('test passphrase'));
    const origin = 'http://' + host + ':' + port;
    const login = (body: object) => fetch(origin + '/desktop/login', {
        method: 'POST', headers, body: JSON.stringify(body),
    });
    assert.equal((await fetch(origin + '/api/settings')).status, 401);
    assert.equal((await login({ password: 'wrong' })).status, 401);
    assert.equal((await login({})).status, 401);
    const response = await login({ password: 'test passphrase' });
    assert.equal(response.status, 200);
    const { token, media } = await response.json();
    const auth = { headers: { ...headers, Authorization: 'Bearer ' + token } };
    assert.equal((await fetch(origin + '/desktop/remote', auth)).status, 403);
    assert.equal((await fetch(origin + '/api/settings', auth)).status, 200);
    assert.equal(await (await fetch(origin + '/media/' + media + '/assets/example')).text(), 'example');
    assert.equal((await fetch(origin + '/media/' + media + '/api/settings')).status, 401);
    const base = 'ws://' + host + ':' + port;
    for (const path of ['/ws/chat', '/ws/pty']) {
        await assert.rejects(once(new WebSocket(base + path), 'open'));
    }
    const clients = ['/ws/chat', '/ws/pty'].map(path => new WebSocket(base + path, 'sbot.' + token));
    await Promise.all(clients.map(client => once(client, 'open')));
    const closed = clients.map(client => once(client, 'close'));
    assert.equal((await save(true, 'new passphrase')).status, 200);
    await Promise.all(closed);
    assert.equal((await fetch(origin + '/api/settings', auth)).status, 401);
    assert.equal((await save(false)).status, 200);
    await assert.rejects(fetch(origin + '/api/settings'));
    assert.equal((await save(true)).status, 200);
    remote.close();
    const restored = new DesktopRemote(file, local);
    try {
        await restored.restore();
        assert.equal((await login({ password: 'new passphrase' })).status, 200);
        assert.equal((await login({ password: 'test passphrase' })).status, 401);
    } finally { restored.close(); }
    await assert.rejects(fetch(origin + '/api/settings'));
});
