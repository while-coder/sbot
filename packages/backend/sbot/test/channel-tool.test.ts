import { ChannelManager } from '../src/Channel/ChannelManager';
import type { IChannelService } from 'channel.base';
import { feishuUserService, larkPlugin } from 'channel.lark';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { createChannelFiles } from '../src/Channel/ChannelFiles';
import { createChannelTool } from '../src/Channel/ChannelTool';

function fixture(personal = false) {
    const rows = [
        { id: 7, channelId: 'a', sessionId: 'oc_group', sessionName: 'Project', autoSessionName: 'Engineering' },
        { id: 8, channelId: 'b', sessionId: 'remote', sessionName: '', autoSessionName: 'Ops' },
    ];
    const sent: unknown[] = [];
    const data = {
        listSessionTargets: async (channelId?: string) => rows.filter(row => !channelId || row.channelId === channelId),
        getSession: async (id: number) => rows.find(row => row.id === id) ?? null,
    };
    const channels = new ChannelManager(data as never);
    channels.getPlugin = type => type === 'lark' ? larkPlugin : undefined;
    channels.getChannelIds = () => ['a', 'b'];
    channels.getChannel = id => ({ name: id, type: id === 'a' ? 'lark' : 'slack', config: { appId: 'cli_demo' } } as never);
    const service = {
        async sendTextToSession(id: string, text: string) { sent.push({ id, text }); },
        async sendFileToSession(id: string, buffer: Buffer, name: string) { sent.push({ id, size: buffer.length, name }); },
    };
    channels.getService = () => service as IChannelService;
    const account = {
        account: { name: 'Tester' }, enabled: { user: ['text', 'file'] }, senders: { app: 'cli_demo', user: 'ou_me' },
        searchChats: async () => ({ chats: [
            { chatId: 'oc_group', name: 'Project' }, { chatId: 'oc_new', name: 'Project' },
        ] }),
        searchUsers: async () => ({ users: [{ openId: 'ou_team', name: 'Project Manager' }] }),
        send: async (sender: string, recipient: unknown, message: unknown) => sent.push({ sender, recipient, message }),
    };
    const controller = new AbortController();
    const binding = mock.method(feishuUserService, 'bindChat', () => personal ? account : undefined);
    const messaging = channels.createMessaging();
    binding.mock.restore();
    const api = createChannelTool(messaging, controller.signal, createChannelFiles('.', '.', {} as never));
    const search = async (query = '') => JSON.parse((await api.tool.invoke({ action: 'search', query })).content[0].text).items;
    return { ...api, messaging, search, sent, account, controller, rows, channels };
}

test('channel searches all saved sessions without a Feishu login and routes by database ID', async () => {
    const { search, tool, sent, approvalPreview } = fixture();
    assert.equal((await search()).length, 2);
    assert.equal((await search('ENGINEER'))[0].name, 'Project');
    assert.equal((await search('slack'))[0].sessionId, 8);
    const args = { action: 'send', sessionId: 8, text: 'done' };
    const preview = await approvalPreview({ name: 'channel', args } as never);
    assert.equal(preview?.approvalOnce, true);
    assert.match(preview?.args.recipient, /Ops/);
    assert.equal(preview?.args.text, 'done');
    assert.deepEqual(sent, []);
    await tool.invoke(args);
    assert.deepEqual(sent, [{ id: 'remote', text: 'done' }]);
});

test('personal messaging is scoped to the authorized domestic Feishu app', async () => {
    const { search, tool, sent, account, approvalPreview } = fixture(true);
    assert.deepEqual((await search('project'))[0].senders, ['channel', 'user']);
    const args = { action: 'send', sessionId: 7, sender: 'user', text: 'hello' };
    await tool.invoke(args);
    assert.deepEqual(sent, [{ sender: 'user', recipient: { type: 'chat_id', id: 'oc_group' }, message: { text: 'hello' } }]);
    account.senders.app = 'other';
    assert.deepEqual((await search('project'))[0].senders, ['channel']);
    await assert.rejects(approvalPreview({ name: 'channel', args } as never), /unavailable/);
});

test('channel sends a workspace file by buffer and rejects paths outside the workspace', async () => {
    const { tool, sent, approvalPreview } = fixture();
    const args = { action: 'send_file', sessionId: 8, path: 'package.json' };
    await tool.invoke(args);
    assert.equal(sent.length, 1);
    assert.equal((sent[0] as { name: string }).name, 'package.json');
    args.path = '../outside';
    await assert.rejects(approvalPreview({ name: 'channel', args } as never), /workspace-relative/);
});

test('personal directory merges by ID, previews a contact, and sends without a saved session', async () => {
    const { account, search, tool, sent, approvalPreview } = fixture(true);
    account.enabled.user.push('users', 'chats');
    const items = await search('project');
    assert.deepEqual(items.map((item: any) => [item.sessionId, item.remoteId]), [
        [7, 'oc_group'], [undefined, 'oc_new'], [undefined, 'ou_team'],
    ]);
    assert.deepEqual(items[1].senders, ['user']);
    const args = { action: 'send', channelId: 'a', remoteId: 'ou_team', sender: 'user', text: 'hello' };
    const preview = await approvalPreview({ name: 'channel', args } as never);
    assert.match(preview?.args.recipient, /Project Manager.*ou_team/);
    await tool.invoke(args);
    assert.deepEqual(sent[0], { sender: 'user', recipient: { type: 'open_id', id: 'ou_team' }, message: { text: 'hello' } });
    await tool.invoke({ action: 'send_file', channelId: 'a', remoteId: 'oc_new', sender: 'user', path: 'package.json' });
    assert.deepEqual((sent[1] as any).recipient, { type: 'chat_id', id: 'oc_new' });
    assert.equal((sent[1] as any).message.file.originalname, 'package.json');
    await assert.rejects(approvalPreview({ name: 'channel', args: { ...args, channelId: 'b' } } as never), /authorized/);
    await assert.rejects(approvalPreview({ name: 'channel', args: { ...args, sender: 'channel' } } as never), /unavailable/);
});

test('remote search works with zero local sessions and preserves partial results on failure', async () => {
    const { account, tool, search, rows } = fixture(true);
    account.enabled.user.push('users', 'chats');
    let calls = 0;
    account.searchChats = async () => { calls++; throw new Error('offline'); };
    const lookup = async (query: string, extra: object = {}) =>
        JSON.parse((await tool.invoke({ action: 'search', query, ...extra })).content[0].text);
    await lookup('project', { localOnly: true });
    await lookup('project', { channelId: 'b' });
    await search();
    assert.equal(calls, 0);
    const result = await lookup('project');
    assert.deepEqual(result.items.map((item: any) => item.remoteId), ['oc_group', 'ou_team']);
    assert.equal(result.warnings.length, 1);
    assert.equal(calls, 1);
    rows.length = 0;
    assert.equal((await lookup('manager')).items[0].remoteId, 'ou_team');
});

test('optional service search merges by channel and native ID, then sends via that service', async () => {
    const { channels, tool, search, approvalPreview, sent } = fixture();
    const service = {
        async searchSessions(query: string, signal: AbortSignal) {
            assert.equal(query, 'project');
            assert.equal(signal.aborted, false);
            return [
                { remoteId: 'oc_group', name: 'Another platform' },
                { remoteId: 'remote', name: 'Project alias' },
                { remoteId: 'remote', name: 'Duplicate' },
            ];
        },
        async sendTextToSession(id: string, text: string) { sent.push({ id, text }); },
        async sendFileToSession(id: string, _data: Buffer, name: string) { sent.push({ id, name }); },
    };
    const original = channels.getService;
    channels.getService = (id: string) => id === 'b' ? service as IChannelService : original(id);
    const items = await search('project');
    assert.deepEqual(items.map((item: any) => [item.channelId, item.sessionId, item.name]), [
        ['a', 7, 'Project'], ['b', undefined, 'Another platform'], ['b', 8, 'Ops'],
    ]);
    const args = { action: 'send', channelId: 'b', remoteId: 'oc_group', text: 'done' };
    const approval = await approvalPreview({ name: 'channel', args } as never);
    assert.match(approval?.args.recipient, /Another platform/);
    await tool.invoke(args);
    await tool.invoke({ ...args, action: 'send_file', path: 'package.json' });
    assert.deepEqual(sent, [{ id: 'oc_group', text: 'done' }, { id: 'oc_group', name: 'package.json' }]);
    channels.getService = original;
    await assert.rejects(approvalPreview({ name: 'channel', args } as never), /unavailable/);
});

test('one failing service leaves other remote and local matches available', async () => {
    const { channels, tool } = fixture();
    const original = channels.getService;
    channels.getService = (id: string) => ({
        ...original(id)!,
        async searchSessions() {
            if (id === 'a') throw new Error('offline');
            return [{ remoteId: 'new', name: 'Project' }];
        },
    });
    const result = JSON.parse((await tool.invoke({ action: 'search', query: 'project' })).content[0].text);
    assert.deepEqual(result.items.map((item: any) => item.remoteId), ['oc_group', 'new']);
    assert.deepEqual(result.warnings, ['Remote search failed for channel a']);
});

test('notifications can search and send directly with isolated discovery per caller', async () => {
    const { messaging, channels, sent } = fixture();
    const service = channels.getService('a')!;
    service.searchSessions = async () => [{ remoteId: 'team', name: 'Team' }];
    const { items } = await messaging.search({ channelId: 'a', query: 'Team' });
    const recipient = { channelId: items[0].channelId, remoteId: items[0].remoteId };
    await messaging.send(recipient, { text: 'Build finished' });
    channels.getPlugin = () => undefined;
    await assert.rejects(channels.createMessaging().send(recipient, { text: 'Other caller' }), /authorized/);
    assert.deepEqual(sent, [{ id: 'team', text: 'Build finished' }]);
});

test('direct messaging selects the channel identity by default and never falls back from a requested user', async () => {
    const { messaging, sent, channels } = fixture(true);
    await messaging.send({ sessionId: 7 }, { text: 'bot' });
    await messaging.send({ sessionId: 7, sender: 'user' }, { text: 'personal' });
    assert.deepEqual(sent, [
        { id: 'oc_group', text: 'bot' },
        { sender: 'user', recipient: { type: 'chat_id', id: 'oc_group' }, message: { text: 'personal' } },
    ]);
    await assert.rejects(messaging.send({ sessionId: 8, sender: 'user' }, { text: 'other channel' }), /unavailable/);
    const channel = channels.getChannel('a')!;
    channels.getChannel = () => ({ ...channel, config: { ...channel.config, domain: 'lark' } });
    await assert.rejects(messaging.send({ sessionId: 7, sender: 'user' }, { text: 'international' }), /unavailable/);
    assert.equal(sent.length, 2);
});
