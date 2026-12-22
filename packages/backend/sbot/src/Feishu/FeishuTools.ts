import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createAgentTool, createSuccessResult, createTextContent, MessageRole, type ChatToolCall, type IAgentSaverService } from 'scorpio.ai';
import { z } from 'zod';
import { FeishuError, feishuFileLimit, type Action, type Identity, type FeishuChatAccount } from './FeishuUserService';

const sendMessage = 'feishu_send_message';
const sendFile = 'feishu_send_file';
const searchChats = 'feishu_search_chats';
const searchUsers = 'feishu_search_users';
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

function isInside(root: string, target: string) {
    const relative = path.relative(root, target);
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function destination(id: string) {
    return { id, type: id.startsWith('oc_') ? 'chat_id' as const : 'open_id' as const };
}

async function readFileInside(root: string, candidate: string) {
    const actualRoot = await realpath(root);
    const actualFile = await realpath(candidate);
    if (!isInside(actualRoot, actualFile)) throw new FeishuError('The file resolves outside the authorized directory');
    const handle = await open(actualFile, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || !stat.size || stat.size > feishuFileLimit) {
            throw new FeishuError('Choose a non-empty regular file up to 30 MB');
        }
        const buffer = Buffer.allocUnsafe(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        if (offset !== stat.size) throw new FeishuError('The file changed during reading. Save it and try again.');
        return buffer.subarray(0, offset);
    } finally {
        await handle.close();
    }
}

export function createFeishuTools(account: FeishuChatAccount, workPath: string, attachmentDir: string, saver: IAgentSaverService, connection: AbortSignal) {
    const recipientNames = new Map<string, string>();
    const workspace = path.resolve(workPath);

    async function locateFile(input: string) {
        if (path.isAbsolute(input)) {
            const candidate = path.resolve(input);
            if (isInside(path.resolve(attachmentDir), candidate)) {
                for (const { message } of await saver.getAllMessages(true)) {
                    if (message.role !== MessageRole.Human || !Array.isArray(message.content)) continue;
                    for (const part of message.content) {
                        if (part.type === 'attachment' && part.filePath === input && typeof part.name === 'string') {
                            return { root: attachmentDir, candidate, name: part.name };
                        }
                    }
                }
            }
        } else if (!path.win32.isAbsolute(input) && !/[:\0]/.test(input)) {
            const candidate = path.resolve(workspace, input);
            if (isInside(workspace, candidate)) return { root: workspace, candidate, name: path.basename(candidate) };
        }
        throw new FeishuError('Use a workspace-relative path or an attachment from this conversation');
    }

    function signalFor(signal?: AbortSignal) {
        return signal ? AbortSignal.any([connection, signal]) : connection;
    }

    const identities = (action: Action) => (['app', 'user'] as const).filter(id => account.enabled[id].includes(action));
    const identity = (action: Action) => z.enum(identities(action) as [Identity, ...Identity[]])
        .describe('app = application bot, user = signed-in person. Respect the requested identity. Ask before sending if both are available and unclear.');
    const textSchema = textArgs.extend({ identity: identity('text') });
    const fileSchema = fileArgs.extend({ identity: identity('file') });
    const actionByTool: Record<string, Action> = {
        [searchChats]: 'chats', [searchUsers]: 'users', [sendMessage]: 'text', [sendFile]: 'file',
    };
    const tools = [
        createAgentTool({
            name: searchChats,
            description: 'Search Feishu group chats visible to the authorized account by group name. If results are ambiguous, ask the user to choose the intended group before sending.',
            schema: z.object({
                identity: identity('chats'),
                query: z.string().trim().min(1).max(64),
                pageToken: z.string().min(1).max(4096).optional().describe('Pass nextPageToken from a previous search.'),
            }),
            async func({ identity, query, pageToken }, ctx) {
                const results = await account.searchChats(identity, query, pageToken, signalFor(ctx?.signal));
                for (const chat of results.chats) if (chat.name) recipientNames.set(chat.chatId, chat.name);
                return createSuccessResult(createTextContent(JSON.stringify(results)));
            },
        }),
        createAgentTool({
            name: searchUsers,
            description: 'Resolve a Feishu open ID. App requires an exact email or mobile number. User searches by name. Ask the user to disambiguate matches before sending.',
            schema: z.object({
                identity: identity('users'),
                query: z.string().trim().min(1).max(254),
                pageToken: z.string().min(1).max(4096).optional(),
            }),
            async func({ identity, query, pageToken }, ctx) {
                const results = await account.searchUsers(identity, query, pageToken, signalFor(ctx?.signal));
                for (const user of results.users) if (user.name) recipientNames.set(user.openId, user.name);
                return createSuccessResult(createTextContent(JSON.stringify(results)));
            },
        }),
        createAgentTool({
            name: sendMessage,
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
                const file = await locateFile(args.path);
                const buffer = await readFileInside(file.root, file.candidate);
                const result = await account.send(args.identity, destination(args.recipient), { file: { buffer, originalname: file.name } }, signal);
                return createSuccessResult(createTextContent(JSON.stringify(result)));
            },
        }),
    ].filter(tool => identities(actionByTool[tool.name]).length > 0);

    async function approvalPreview(call: ChatToolCall): Promise<ChatToolCall | undefined> {
        const schema = call.name === sendMessage ? textSchema : call.name === sendFile ? fileSchema : undefined;
        if (!schema) return;
        const input = schema.parse(call.args);
        const name = recipientNames.get(input.recipient);
        const args: Record<string, string> = {
            sender: input.identity === 'app' ? `Feishu Bot (${account.senders.app})` : `Feishu User · ${account.account?.name} (${account.senders.user})`,
            recipient: name ? `${name} (${input.recipient})` : input.recipient,
        };
        if ('text' in input) args.text = input.text;
        else {
            args.file = (await locateFile(input.path)).name;
            args.path = input.path;
        }
        return { ...call, args, approvalOnce: true };
    }

    return { tools, approvalPreview };
}
