import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canAccessLocalFeishu } from '../src/Feishu/FeishuAccess';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FeishuConfigStore, FeishuUserService, feishuUserService, larkPlugin, type Action } from 'channel.lark';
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
        if (path.endsWith('/user')) {
            const params = new URL(url).searchParams;
            if (params.get('query') === 'Many') {
                const offset = Number(params.get('page_token'));
                return ok({
                    users: Array.from({ length: 20 }, (_, i) => ({ open_id: `ou_${offset + i}` })),
                    has_more: offset < 60, page_token: String(offset + 20),
                });
            }
            return ok({ users: [{ open_id: recipient.id, name: 'Friend' }] });
        }
        if (path.endsWith('/search')) {
            const next = new URL(url).searchParams.get('page_token');
            if (JSON.parse(String(options.body)).query === 'Many') {
                const offset = Number(next);
                const source = auth === 'Bearer bot' ? 'app' : 'user';
                return ok({
                    items: Array.from({ length: 20 }, (_, i) => ({ meta_data: { chat_id: `oc_${source}_${offset + i}` } })),
                    has_more: offset < 60, page_token: String(offset + 20),
                });
            }
            const ids = next ? ['oc_group', 'oc_more'] : ['oc_group', auth === 'Bearer bot' ? 'oc_app' : 'oc_user'];
            return ok({
                items: ids.map(chat_id => ({ meta_data: { chat_id } })),
                has_more: auth === 'Bearer person' && !next, page_token: 'next',
            });
        }
        if (path === '/open-apis/contact/v3/users/ou_friend' || path === '/open-apis/im/v1/chats/oc_group') {
            assert.equal(new URL(url).searchParams.get('user_id_type'), 'open_id');
            return path.endsWith('ou_friend')
                ? ok({ user: { name: 'Friend', department_ids: ['od_test'],
                    email: 'a@example.org', enterprise_email: 'b@example.org', mobile: '12345' } })
                : ok({ name: 'Team', owner_id: 'ou_friend' });
        }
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
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_search', 'feishu_send_file']);
    assert.equal((await bot.searchUsers('app', 'friend@example.com')).users[0].openId, recipient.id);
    const search = tools().tools[0];
    assert.deepEqual(Object.keys(search.schema.properties), ['query']);
    const appOnly = await search.invoke({ query: 'Group' });
    assert.deepEqual(JSON.parse(appOnly.content[0].text).users, []);
    assert.deepEqual(JSON.parse(appOnly.content[0].text).chats[0].identities, ['app']);
    await assert.rejects(bot.send('app', recipient, { text: 'blocked' }), /disabled/);
    await bot.send('app', recipient, file);
    assert.deepEqual(calls.slice(-2), ['/open-apis/im/v1/files Bearer bot', '/open-apis/im/v1/messages Bearer bot']);

    await configure(['text', 'chats', 'users'], ['users', 'chats']);
    await assert.rejects(bot.send('app', recipient, file), /changed/);
    await service.begin();
    assert.equal(scope, 'contact:user:search im:chat:read');
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_search', 'feishu_send_text']);
    await delay(1100);
    const mixed = service.bindChat()!;
    for (const tool of tools().tools) assert.doesNotMatch(tool.description, /ou_self/);
    const combined = tools().tools[0];
    const result = JSON.parse((await combined.invoke({ query: 'Group' })).content[0].text);
    assert.deepEqual(result.users, [{ openId: recipient.id, name: 'Friend', identities: ['user'] }]);
    const email = JSON.parse((await combined.invoke({ query: 'friend@example.com' })).content[0].text);
    assert.deepEqual(email.users, [{ openId: recipient.id, name: 'Friend', identities: ['app', 'user'] }]);
    assert.deepEqual(result.chats.map((chat: any) => [chat.chatId, chat.identities]), [
        ['oc_group', ['app', 'user']], ['oc_app', ['app']], ['oc_user', ['user']],
        ['oc_more', ['user']],
    ]);
    const before = calls.length;
    const many = JSON.parse((await combined.invoke({ query: 'Many' })).content[0].text);
    assert.equal(calls.length - before, 9);
    assert.equal(many.users.length, 50);
    assert.equal(many.users[49].openId, 'ou_49');
    for (const id of ['app', 'user']) {
        assert.deepEqual(many.chats.filter((chat: any) => chat.identities.includes(id)).map((chat: any) => chat.chatId),
            Array.from({ length: 50 }, (_, i) => `oc_${id}_${i}`));
    }
    assert.equal((await mixed.searchUsers('user', 'Friend')).users[0].openId, recipient.id);
    assert.match(calls.at(-1)!, /Bearer person$/);
    await assert.rejects(mixed.send('user', recipient, { text: 'blocked' }), /disabled/);
    await service.send('cli_test', recipient, { text: 'hello' });
    assert.match(calls.at(-1)!, /Bearer bot$/);

    await assert.rejects(mixed.getUser('user', recipient.id), /disabled/);
    assert.throws(() => configure([], ['user_email']), /Enable user details/);
    await configure(['get_group', 'get_user', 'text'], ['get_user', 'get_group', 'user_email']);
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_get_user', 'feishu_get_group', 'feishu_send_text']);
    const basic = await tools().tools[0].invoke({ openId: recipient.id });
    assert.deepEqual(JSON.parse(basic.content[0].text), {
        openId: recipient.id, name: 'Friend', department_ids: ['od_test'],
    });
    assert.match(calls.at(-1)!, /Bearer bot$/);
    const appGroup = await tools().tools[1].invoke({ chatId: 'oc_group' });
    assert.equal(JSON.parse(appGroup.content[0].text).owner_id, recipient.id);
    assert.match(calls.at(-1)!, /Bearer bot$/);
    await service.begin();
    const detailScopes = [
        'contact:contact.base:readonly', 'contact:user.base:readonly',
    ];
    const { scopeMap } = service.status();
    assert.deepEqual(scopeMap.app.get_user, detailScopes);
    assert.deepEqual(scopeMap.user.get_user, detailScopes);
    assert.deepEqual(scopeMap.user.user_phone, ['contact:user.phone:readonly']);
    assert.deepEqual(scopeMap.user.user_employee, ['contact:user.employee:readonly']);
    assert.equal(scope, [...detailScopes, 'im:chat:read', 'contact:user.email:readonly'].join(' '));
    await delay(1100);
    const details = tools();
    const [getUser, getGroup] = details.tools;
    const profile = await getUser.invoke({ openId: recipient.id });
    assert.deepEqual(JSON.parse(profile.content[0].text), {
        openId: recipient.id, name: 'Friend', department_ids: ['od_test'], email: 'a@example.org',
    });
    assert.match(calls.at(-1)!, /Bearer person$/);
    assert.deepEqual(Object.keys(getUser.schema.properties), ['openId']);
    assert.deepEqual(Object.keys(getGroup.schema.properties), ['chatId']);
    await getGroup.invoke({ chatId: 'oc_group' });
    assert.match(calls.at(-1)!, /Bearer person$/);
    const confirmation = await details.approvalPreview({
        name: 'feishu_send_text', args: { identity: 'app', recipient: 'oc_group', text: 'hello' },
    });
    assert.equal(confirmation?.args.recipient, 'Team (oc_group)');
    const count = calls.length;
    await assert.rejects(getGroup.invoke({ chatId: recipient.id }));
    await assert.rejects(getUser.invoke({ openId: 'ou_friend/other' }));
    assert.equal(calls.length, count);

    await configure(['get_user', 'user_employee', 'user_phone'], ['get_user']);
    const reduced = await service.bindChat()!.getUser('user', recipient.id);
    assert.equal(reduced.email, undefined);
    const employee = await service.bindChat()!.getUser('app', recipient.id);
    assert.equal(employee.enterprise_email, 'b@example.org');
    assert.equal(employee.mobile, '12345');
    assert.equal(employee.email, undefined);

    await configure(['text'], ['text', 'file']);
    await assert.rejects(getUser.invoke({ openId: recipient.id }), /changed/);
    assert.equal(service.status().account, null);
    await service.begin();
    assert.equal(scope, 'im:message im:message.send_as_user im:resource');
    await delay(1100);
    service = restart();
    t.mock.method(feishuUserService, 'bindChat', () => service.bindChat());
    const resolveAccount = larkPlugin.bindPersonal!()!;
    assert.equal(resolveAccount({ appId: 'cli_other' }), undefined);
    const personal = resolveAccount({ appId: 'cli_test' })!;
    await personal.sendText!(recipient.id, 'personal test', new AbortController().signal);
    assert.match(calls.at(-1)!, /Bearer person$/);
    const both = service.bindChat()!;
    assert.equal(both.account?.openId, 'ou_self');
    assert.deepEqual(tools().tools.map(tool => tool.name), ['feishu_send_text', 'feishu_send_file']);
    const { tools: [sendText, sendFile], approvalPreview } = tools();
    const args = { recipient: recipient.id, text: 'hello' };
    const preview = await approvalPreview({ name: sendText.name, args });
    assert.match(preview?.args.sender, /Feishu User · Tester/);
    await sendText.invoke(args);
    assert.match(calls.at(-1)!, /Bearer person$/);
    await sendText.invoke({ ...args, identity: 'app' });
    assert.match(calls.at(-1)!, /Bearer bot$/);
    await sendFile.invoke({ recipient: recipient.id, path: 'package.json' });
    assert.deepEqual(calls.slice(-2), ['/open-apis/im/v1/files Bearer person', '/open-apis/im/v1/messages Bearer person']);
    service.disconnect();
    assert.equal(restart().status().account, null);
    const afterDisconnect = calls.length;
    await assert.rejects(personal.sendText!(recipient.id, 'revoked', new AbortController().signal), /changed/);
    assert.equal(larkPlugin.bindPersonal!(), undefined);
    assert.equal(calls.length, afterDisconnect);
    await assert.rejects(both.send('user', recipient, file), /changed/);
    await assert.rejects(tools().tools[0].invoke(args));
    await service.send('cli_test', recipient, { text: 'still enabled' });
    service.clear();
    assert.equal(service.bindChat(), undefined);
});
