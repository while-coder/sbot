import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FeishuConfigStore } from '../src/Feishu/FeishuConfigStore';
import { canAccessLocalFeishu } from '../src/Feishu/FeishuAccess';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FeishuUserService, type Action } from '../src/Feishu/FeishuUserService';
import { createFeishuTools } from '../src/Feishu/FeishuTools';

const recipient = { type: 'open_id', id: 'ou_friend' } as const;
const file = { file: { buffer: Buffer.from('hello'), originalname: 'test.txt' } };

test('Feishu local credentials exclude LAN and foreign web origins', () => {
    const allowed = (remoteAddress: string, origin: string) => canAccessLocalFeishu({
        socket: { remoteAddress }, headers: { origin, host: 'localhost:5510' },
    } as IncomingMessage);
    assert.equal(allowed('::1', 'http://localhost:5510'), true);
    assert.equal(allowed('192.168.1.2', 'http://localhost:5510'), false);
    assert.equal(allowed('127.0.0.1', 'https://example.com'), false);
});

test('Feishu settings survive restarts without a browser key', async t => {
    const directory = mkdtempSync(path.join(tmpdir(), 'sbot-feishu-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const restart = () => new FeishuUserService(new FeishuConfigStore(directory));
    t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, tenant_access_token: 'tenant' }));
    await restart().configure('cli_test', 'example-secret');
    const restored = restart();
    assert.equal(restored.status().appId, 'cli_test');
    assert.equal(restored.bindChat(), undefined);
    const features = { app: ['text'], user: ['users'], refresh: true };
    restored.applyPermissions('cli_test', features);
    const reopened = restart();
    assert.deepEqual(reopened.bindChat()?.enabled, { app: ['text'], user: [] });
    assert.deepEqual(reopened.status().features, features);
    const files = readdirSync(directory);
    assert.deepEqual(files.sort(), ['config.bin', 'config.key']);
    assert.equal(readFileSync(path.join(directory, files[0])).includes('example-secret'), false);
    assert.equal(JSON.stringify(reopened.status()).includes('example-secret'), false);
    const store = new FeishuConfigStore(directory);
    store.write({ ...store.read(), grant: {
        account: { name: 'Tester', openId: 'ou_self' },
        tokens: { accessToken: 'expired', expiresAt: 0, refreshToken: 'first',
            refreshExpiresAt: Date.now() + 60000, scope: ['contact:user:search', 'offline_access'] },
    } });
    let refreshed = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        if (url.endsWith('/token')) {
            refreshed++;
            assert.equal((options.body as URLSearchParams).get('refresh_token'), 'first');
            return Response.json({ code: 0, access_token: 'fresh', refresh_token: 'second', scope: 'contact:user:search offline_access' });
        }
        assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fresh');
        return Response.json({ code: 0, data: { users: [] } });
    });
    await restart().bindChat()!.searchUsers('user', 'Friend');
    await restart().bindChat()!.searchUsers('user', 'Friend');
    assert.equal(refreshed, 1);
    assert.equal(store.read().grant.tokens.refreshToken, 'second');
    reopened.clear();
    assert.equal(restart().status().appId, null);
});

test('Feishu tools enforce the selected identity, actions and current grant', async t => {
    const directory = mkdtempSync(path.join(tmpdir(), 'sbot-feishu-grant-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const restart = () => new FeishuUserService(new FeishuConfigStore(directory));
    let service = restart();
    const calls: string[] = [];
    let scope = '';
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        const path = new URL(url).pathname;
        const auth = new Headers(options.headers).get('Authorization');
        calls.push(path + ' ' + auth);
        const ok = (data: unknown) => Response.json({ code: 0, data });
        if (path.endsWith('/internal')) return Response.json({ code: 0, tenant_access_token: 'bot' });
        if (path.endsWith('/device_authorization')) {
            scope = (options.body as URLSearchParams).get('scope')!;
            return Response.json({ device_code: 'code', verification_uri: 'https://accounts.feishu.cn/', interval: 1 });
        }
        if (path.endsWith('/token')) return Response.json({ access_token: 'person', scope });
        if (path.endsWith('/user_info')) return ok({ open_id: 'ou_self', name: 'Tester' });
        if (path.endsWith('/batch_get_id')) return ok({ user_list: [{ user_id: recipient.id }] });
        if (path.endsWith('/user')) return ok({ users: [{ open_id: recipient.id, name: 'Friend' }] });
        if (path.endsWith('/search')) return ok({ items: [{ meta_data: { chat_id: 'oc_group' } }] });
        if (path.endsWith('/files')) return ok({ file_key: 'uploaded' });
        if (path.endsWith('/messages')) return ok({ message_id: 'sent' });
        throw new Error(path);
    });
    const saved = await service.configure('cli_test', 'secret');
    assert.deepEqual(saved.features, { app: [], user: [], refresh: false });
    assert.equal(service.bindChat(), undefined);
    await assert.rejects(service.begin(), /No user features/);
    assert.equal(calls.length, 1);
    assert.throws(() => service.applyPermissions('cli_other', { app: ['text'], user: [] }), /settings/);
    const configure = (app: Action[], user: Action[]) =>
        service.applyPermissions('cli_test', { app, user });
    const tools = () => createFeishuTools(service.bindChat()!, '.', '.', {} as never, new AbortController().signal);
    await configure(['users', 'chats', 'file'], []);
    await assert.rejects(service.begin(), /No user features/);
    assert.equal(calls.length, 1);
    const bot = service.bindChat()!;
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_search_chats', 'feishu_search_users', 'feishu_send_file']);
    assert.equal((await bot.searchUsers('app', 'friend@example.com')).users[0].openId, recipient.id);
    assert.equal((await bot.searchChats('app', 'Group')).chats[0].chatId, 'oc_group');
    await assert.rejects(bot.send('app', recipient, { text: 'blocked' }), /disabled/);
    await bot.send('app', recipient, file);
    assert.deepEqual(calls.slice(-2), ['/open-apis/im/v1/files Bearer bot', '/open-apis/im/v1/messages Bearer bot']);

    await configure(['text'], ['users']);
    await assert.rejects(bot.send('app', recipient, file), /changed/);
    await service.begin();
    assert.equal(scope, 'contact:user:search');
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_send_message']);
    await delay(1100);
    const mixed = service.bindChat()!;
    assert.equal((await mixed.searchUsers('user', 'Friend')).users[0].openId, recipient.id);
    assert.match(calls.at(-1)!, /Bearer person$/);
    await assert.rejects(mixed.send('user', recipient, { text: 'blocked' }), /disabled/);
    await service.send('cli_test', recipient, { text: 'hello' });
    assert.match(calls.at(-1)!, /Bearer bot$/);

    await configure(['text'], ['text', 'file']);
    assert.equal(service.status().account, null);
    await service.begin();
    assert.equal(scope, 'im:message im:message.send_as_user im:resource');
    await delay(1100);
    service = restart();
    const both = service.bindChat()!;
    assert.equal(both.account?.openId, 'ou_self');
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_send_message', 'feishu_send_file']);
    await both.send('user', recipient, file);
    assert.deepEqual(calls.slice(-2), ['/open-apis/im/v1/files Bearer person', '/open-apis/im/v1/messages Bearer person']);
    service.disconnect();
    assert.equal(restart().status().account, null);
    await assert.rejects(both.send('user', recipient, file), /changed/);
    await service.send('cli_test', recipient, { text: 'still enabled' });
    service.clear();
    assert.equal(service.bindChat(), undefined);
});
