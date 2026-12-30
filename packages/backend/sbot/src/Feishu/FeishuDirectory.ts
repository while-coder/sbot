import type { PersonalDirectory } from '../Channel/ChannelManager';
import type { FeishuChatAccount } from './FeishuUserService';
import { FeishuError, type Identity } from './FeishuUserService';

export const searchLimit = 50;

export function destination(id: string) {
    return { id, type: id.startsWith('oc_') ? 'chat_id' as const : 'open_id' as const };
}

export async function searchByIdentity<T extends { name: string } & ({ chatId: string } | { openId: string })>(
    sources: Identity[],
    fetchPage: (id: Identity, token?: string) => Promise<{ items: T[]; nextPageToken?: string }>,
) {
    const results = await Promise.all(sources.map(async id => {
        const items: T[] = [];
        const seen = new Set<string>();
        let token: string | undefined;
        do {
            const page = await fetchPage(id, token);
            items.push(...page.items.slice(0, searchLimit - items.length));
            token = page.nextPageToken;
            if (!token || items.length === searchLimit) break;
            if (seen.has(token)) throw new FeishuError('Feishu search returned a repeated page token');
            seen.add(token);
        } while (true);
        return { id, items };
    }));
    const merged = new Map<string, T & { identities: Identity[] }>();
    for (const { id, items } of results) {
        for (const item of items) {
            const recipientId = 'chatId' in item ? item.chatId : item.openId;
            const match = merged.get(recipientId) ?? { ...item, identities: [] as Identity[] };
            if (!match.identities.includes(id)) match.identities.push(id);
            if (item.name && (!match.name || id === 'user')) match.name = item.name;
            merged.set(recipientId, match);
        }
    }
    return [...merged.values()];
}

// Personal access belongs to the initiating local turn, never to the shared bot service.
export function createFeishuDirectory(account?: FeishuChatAccount): PersonalDirectory | undefined {
    if (!account?.account) return;
    const enabled = account.enabled.user;
    return {
        label: `Feishu User · ${account.account.name} (${account.senders.user})`,
        matches: channel => channel?.type === 'lark' && (channel.config.domain ?? 'feishu') === 'feishu'
            && account.senders.app === channel.config.appId,
        accepts: id => /^(oc|ou)_[\w-]{1,128}$/.test(id),
        sendText: enabled.includes('text') ? (id, text, signal) =>
            account.send('user', destination(id), { text }, signal) : undefined,
        sendFile: enabled.includes('file') ? (id, file, signal) =>
            account.send('user', destination(id), { file }, signal) : undefined,
        async searchSessions(keyword, signal, warn) {
            const [groups, people] = await Promise.allSettled([
                searchByIdentity<{ name: string; chatId: string }>(enabled.includes('chats') && keyword.length <= 64 ? ['user'] : [], async (id, token) => {
                    const page = await account.searchChats(id, keyword, token, signal);
                    return { items: page.chats, nextPageToken: page.nextPageToken };
                }),
                searchByIdentity<{ name: string; openId: string }>(enabled.includes('users') && keyword.length <= 254 ? ['user'] : [], async (id, token) => {
                    const page = await account.searchUsers(id, keyword, token, signal);
                    return { items: page.users, nextPageToken: page.nextPageToken };
                }),
            ]);
            signal.throwIfAborted();
            if (groups.status === 'rejected') warn('Feishu group search failed');
            if (people.status === 'rejected') warn('Feishu contact search failed');
            return [
                ...(groups.status === 'fulfilled' ? groups.value.map(item => ({ remoteId: item.chatId, name: item.name })) : []),
                ...(people.status === 'fulfilled' ? people.value.map(item => ({ remoteId: item.openId, name: item.name })) : []),
            ];
        },
    };
}
