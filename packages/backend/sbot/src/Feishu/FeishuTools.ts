import { destination, searchByIdentity, searchLimit } from './FeishuDirectory';
import { createChannelFiles } from '../Channel/ChannelFiles';
import { createAgentTool, createSuccessResult, createTextContent, type ChatToolCall, type IAgentSaverService } from 'scorpio.ai';
import { z } from 'zod';
import { appLookupField, FeishuError, type Action, type Identity, type FeishuChatAccount } from './FeishuUserService';

const sendText = 'feishu_send_text';
const sendFile = 'feishu_send_file';
const getUser = 'feishu_get_user';
const getGroup = 'feishu_get_group';
const search = 'feishu_search';
const recipient = z.string().trim().regex(/^(oc|ou)_[\w-]{1,128}$/)
    .describe('Group chat ID (oc_…) or recipient open ID (ou_…). Use enabled Feishu searches to resolve names.');
const textArgs = z.object({
    recipient,
    text: z.string().refine(text => text.trim() && Buffer.byteLength(text) <= 20 * 1024, 'Expected non-empty text up to 20 KB'),
});
const fileArgs = z.object({
    recipient,
    path: z.string().trim().min(1).max(4096)
        .describe('Relative path within the current workspace, or the exact filePath of a saved attachment from this conversation.'),
});

export function createFeishuTools(account: FeishuChatAccount, workPath: string, attachmentDir: string, saver: IAgentSaverService, connection: AbortSignal) {
    const recipientNames = new Map<string, string>();
    const files = createChannelFiles(workPath, attachmentDir, saver);

    function signalFor(signal?: AbortSignal) {
        return signal ? AbortSignal.any([connection, signal]) : connection;
    }

    const identities = (action: Action) => (['app', 'user'] as const).filter(id => account.enabled[id].includes(action));
    const identity = (action: Action) => {
        const available = identities(action);
        const schema = z.enum(available as [Identity, ...Identity[]]);
        return available.includes('user')
            ? schema.default('user').describe('Default to the signed-in user. Use app only when explicitly requested.')
            : schema.describe('Only the application bot is available. Use it only when explicitly requested.');
    };
    const lookupIdentity = (action: 'get_user' | 'get_group') =>
        account.enabled.user.includes(action) ? 'user' : 'app';
    const textSchema = textArgs.extend({ identity: identity('text') });
    const fileSchema = fileArgs.extend({ identity: identity('file') });
    const actionsByTool: Record<string, Action[]> = {
        [search]: ['chats', 'users'], [getUser]: ['get_user'], [getGroup]: ['get_group'],
        [sendText]: ['text'], [sendFile]: ['file'],
    };
    const tools = [
        createAgentTool({
            name: search,
            description: `Search Feishu groups and people by name, or look up a person by exact email or mobile number. Returns up to ${searchLimit} results per category per enabled identity (app = bot, user = signed-in person). Each result lists matching identities. Ask the user to disambiguate matches before sending.`,
            schema: z.object({
                query: z.string().trim().min(1).max(254),
            }),
            async func({ query }, ctx) {
                const signal = signalFor(ctx?.signal);
                const chatSources = query.length <= 64 ? identities('chats') : [];
                const userSources = identities('users').filter(id => id === 'user' || appLookupField(query));
                if (!chatSources.length && !userSources.length) {
                    throw new FeishuError('Group names must be at most 64 characters. Bot user lookup requires an email or mobile number.');
                }
                const [chats, users] = await Promise.all([
                    searchByIdentity(chatSources, async (id, token) => {
                        const page = await account.searchChats(id, query, token, signal);
                        return { items: page.chats, nextPageToken: page.nextPageToken };
                    }),
                    searchByIdentity(userSources, async (id, token) => {
                        const page = await account.searchUsers(id, query, token, signal);
                        return { items: page.users, nextPageToken: page.nextPageToken };
                    }),
                ]);
                for (const item of [...chats, ...users]) {
                    if (item.name) recipientNames.set('chatId' in item ? item.chatId : item.openId, item.name);
                }
                return createSuccessResult(createTextContent(JSON.stringify({ chats, users })));
            },
        }),
        createAgentTool({
            name: getUser,
            description: 'Get user details using the openId from feishu_search.',
            schema: z.object({
                openId: z.string().trim().regex(/^ou_[\w-]{1,128}$/),
            }),
            async func({ openId }, ctx) {
                const details = await account.getUser(lookupIdentity('get_user'), openId, signalFor(ctx?.signal));
                if (typeof details.name === 'string' && details.name) recipientNames.set(openId, details.name);
                return createSuccessResult(createTextContent(JSON.stringify({ ...details, openId })));
            },
        }),
        createAgentTool({
            name: getGroup,
            description: 'Get group details using the chatId from feishu_search.',
            schema: z.object({
                chatId: z.string().trim().regex(/^oc_[\w-]{1,128}$/),
            }),
            async func({ chatId }, ctx) {
                const details = await account.getGroup(lookupIdentity('get_group'), chatId, signalFor(ctx?.signal));
                if (typeof details.name === 'string' && details.name) recipientNames.set(chatId, details.name);
                return createSuccessResult(createTextContent(JSON.stringify({ ...details, chatId })));
            },
        }),
        createAgentTool({
            name: sendText,
            description: 'Send a plain-text Feishu message as the selected Feishu identity. The user will confirm the sender, recipient and text before sending.',
            schema: textSchema,
            async func(args: z.infer<typeof textSchema>, ctx) {
                const result = await account.send(args.identity, destination(args.recipient), { text: args.text }, signalFor(ctx?.signal));
                return createSuccessResult(createTextContent(JSON.stringify(result)));
            },
        }),
        createAgentTool({
            name: sendFile,
            description: 'Send a file up to 30 MB as the selected Feishu identity. The user will confirm the sender, recipient and file before sending.',
            schema: fileSchema,
            async func(args: z.infer<typeof fileSchema>, ctx) {
                const signal = signalFor(ctx?.signal);
                signal.throwIfAborted();
                const file = await files.read(args.path);
                const result = await account.send(args.identity, destination(args.recipient), { file }, signal);
                return createSuccessResult(createTextContent(JSON.stringify(result)));
            },
        }),
    ].filter(tool => actionsByTool[tool.name].some(action => identities(action).length > 0));

    async function approvalPreview(call: ChatToolCall): Promise<ChatToolCall | undefined> {
        const schema = call.name === sendText ? textSchema : call.name === sendFile ? fileSchema : undefined;
        if (!schema) return;
        const input = schema.parse(call.args);
        const name = recipientNames.get(input.recipient);
        const args: Record<string, string> = {
            sender: input.identity === 'app' ? `Feishu Bot (${account.senders.app})` : `Feishu User · ${account.account?.name} (${account.senders.user})`,
            recipient: name ? `${name} (${input.recipient})` : input.recipient,
        };
        if ('text' in input) args.text = input.text;
        else {
            args.file = (await files.locateFile(input.path)).name;
            args.path = input.path;
        }
        return { ...call, args, approvalOnce: true };
    }

    return { tools, approvalPreview };
}
