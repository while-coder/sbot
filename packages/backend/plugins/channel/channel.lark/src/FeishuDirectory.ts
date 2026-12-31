import type { ChannelAccount, ChannelAccountResolver, ChannelAccounts, ChannelSearchResult } from 'channel.base';
import { appLookupField, FeishuError, feishuAccounts, type FeishuChatAccount, type Identity } from './FeishuUserService';

const limit = 50;
const userId = /^ou_[\w-]{1,128}$/;
const groupId = /^oc_[\w-]{1,128}$/;

export function resolveFeishuRecipientType(id: string, supplied?: string) {
    const type = groupId.test(id) ? 'chat_id' : userId.test(id) ? 'open_id' : undefined;
    if (supplied !== undefined && supplied !== type) throw new FeishuError('Feishu recipientType does not match the remote ID');
    return type;
}

async function collect(fetchPage: (token?: string) => Promise<{ items: ChannelSearchResult[]; nextPageToken?: string }>) {
    const items: ChannelSearchResult[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    do {
        const page = await fetchPage(token);
        items.push(...page.items.slice(0, limit - items.length));
        token = page.nextPageToken;
        if (!token || items.length === limit) break;
        if (seen.has(token)) throw new FeishuError('Feishu search returned a repeated page token');
        seen.add(token);
    } while (true);
    return items;
}

function bindIdentity(account: FeishuChatAccount, identity: Identity): ChannelAccount {
    const enabled = account.enabled[identity];
    const user = identity === 'user' ? account.account : undefined;
    function destination(id: string, recipientType?: string): { id: string; type: 'chat_id' | 'open_id' } {
        const type = resolveFeishuRecipientType(id, recipientType);
        if (!type) throw new FeishuError('Expected a Feishu chat_id or open_id');
        return { id, type };
    }
    return {
        label: user ? `Feishu User · ${user.name} (${user.openId})` : `Feishu Bot (${account.senders.app})`,
        self: user ? { name: user.name, remoteId: user.openId } : undefined,
        accepts: (id, type) => !!resolveFeishuRecipientType(id, type),
        sendText: enabled.includes('text') ? (id, text, signal, type) => {
            if (Buffer.byteLength(text) > 20 * 1024) throw new FeishuError('Expected text up to 20 KB');
            return account.send(identity, destination(id, type), { text }, signal);
        } : undefined,
        sendFile: enabled.includes('file') ? (id, file, signal, type) =>
            account.send(identity, destination(id, type), { file }, signal) : undefined,
        getUser: enabled.includes('get_user') ? async (id, signal) => {
            if (!userId.test(id)) throw new FeishuError('Expected a Feishu user open ID');
            return account.getUser(identity, id, signal);
        } : undefined,
        getGroupMembers: enabled.includes('get_group_members') ? (id, pageToken, signal) => {
            if (!groupId.test(id)) throw new FeishuError('Expected a Feishu group chat ID');
            return account.getGroupMembers(identity, id, pageToken, signal);
        } : undefined,
        getGroup: enabled.includes('get_group') ? async (id, signal) => {
            if (!groupId.test(id)) throw new FeishuError('Expected a Feishu group chat ID');
            return account.getGroup(identity, id, signal);
        } : undefined,
        async searchSessions(keyword, signal, warn) {
            const tasks: Promise<ChannelSearchResult[]>[] = [];
            if (enabled.includes('chats') && keyword.length <= 64) {
                tasks.push(collect(async token => {
                    const page = await account.searchChats(identity, keyword, token, signal);
                    return { items: page.chats.map(({ chatId, name, external }) =>
                        ({ remoteId: chatId, recipientType: 'chat_id', name, kind: 'group' as const, external })), nextPageToken: page.nextPageToken };
                }).catch(() => { warn(`Feishu ${identity} group search failed`); return []; }));
            }
            if (enabled.includes('users') && keyword.length <= 254 && (user || appLookupField(keyword))) {
                tasks.push(collect(async token => {
                    const page = await account.searchUsers(identity, keyword, token, signal);
                    return { items: page.users.map(({ openId, name }) =>
                        ({ remoteId: openId, recipientType: 'open_id', name, kind: 'user' as const })), nextPageToken: page.nextPageToken };
                }).catch(() => { warn(`Feishu ${identity} contact search failed`); return []; }));
            }
            const results = await Promise.all(tasks);
            signal.throwIfAborted();
            return results.flat();
        },
    };
}

export function bindFeishuAccounts(channelId: string): ChannelAccountResolver | undefined {
    const account = feishuAccounts.get(channelId).bindChat();
    if (!account) return;
    const identities: ChannelAccounts = {};
    if (account.enabled.app.length) identities.channel = bindIdentity(account, 'app');
    if (account.account) identities.user = bindIdentity(account, 'user');
    return config => (config.domain ?? 'feishu') === 'feishu' && config.appId === account.senders.app
        ? identities : undefined;
}
