import type { createChannelFiles } from './ChannelFiles';
import { createAgentTool, createSuccessResult, createTextContent, type ChatToolCall } from 'scorpio.ai';
import { z } from 'zod';
import type { ChannelManager } from './ChannelManager';

const schema = z.object({
    action: z.enum(['search', 'get_user', 'get_group', 'get_group_members', 'send', 'send_file']),
    query: z.string().optional().describe('Search saved conversations and available remote directories by name, exact email or phone when supported. Omit to list saved sessions and configured notification targets.'),
    channelId: z.string().optional().describe('Restrict search to one channel. Required for remote sends.'),
    localOnly: z.boolean().optional().describe('Keep the search query local to sbot.'),
    recipientType: z.string().optional().describe('Native ID type, e.g. open_id or chat_id. Pass the exact recipientType returned by search or get_group_members for lookups and sends.'),
    remoteId: z.string().optional().describe('For a remote result use its channelId and remoteId and an available sender instead of sessionId.'),
    pageToken: z.string().optional().describe('For get_group_members, pass nextPageToken from the previous page for the same group and sender.'),
    offset: z.number().int().nonnegative().optional(),
    sessionId: z.number().int().optional().describe('For send, use the numeric sessionId returned by search.'),
    text: z.string().optional(),
    path: z.string().optional().describe('For send_file use a workspace-relative path or the exact filePath of an attachment from this conversation, up to 30 MB.'),
    sender: z.enum(['channel', 'user']).optional().describe('Search both identities by default. Details prefer user. Sends default to channel (application). Use user only when requested.'),
});
type Input = z.infer<typeof schema>;

function checkContent(input: Input) {
    const isFile = input.action === 'send_file';
    if (!(isFile ? input.path : input.text)?.trim()) throw new Error('Missing message text or file path');
    return isFile;
}

export function createChannelTool(messaging: ReturnType<ChannelManager['createMessaging']>, connection: AbortSignal, files: ReturnType<typeof createChannelFiles>) {
    const tool = createAgentTool({
        name: 'channel',
        description: 'Search saved sessions across all channels plus available remote directories or get_user/get_group details by channelId and remoteId. Use get_group_members with a group sessionId or channelId + remoteId to list members. Send a text notification (send) or a file (send_file). Search first, clarify ambiguous matches, then send to one saved sessionId or a remote channelId + remoteId. For a configured default notification target, channelId alone suffices. Only send to targets with notify or send_file capability respectively. Chat alone permits replies only. Each send needs confirmation.',
        schema,
        async func(input: Input, ctx) {
            const signal = ctx?.signal ? AbortSignal.any([connection, ctx.signal]) : connection;
            signal.throwIfAborted();
            if (input.action === 'search') {
                return createSuccessResult(createTextContent(JSON.stringify(await messaging.search(input, signal))));
            }
            if (input.action === 'get_user' || input.action === 'get_group' || input.action === 'get_group_members') {
                return createSuccessResult(createTextContent(JSON.stringify(await messaging.details(input, input.action, signal))));
            }
            const message = checkContent(input) ? { file: await files.read(input.path!) } : { text: input.text! };
            const result = await messaging.send(input, message, signal);
            return createSuccessResult(createTextContent(JSON.stringify(result)));
        },
    });

    async function approvalPreview(call: ChatToolCall): Promise<ChatToolCall | undefined> {
        const input = schema.parse(call.args);
        if (input.action !== 'send' && input.action !== 'send_file') return;
        const { target, senderLabel, remoteId } = await messaging.resolve(input, checkContent(input));
        return { ...call, approvalOnce: true, args: {
            channelId: target.channelId, recipientType: target.recipientType, sender: senderLabel,
            recipient: `${target.channel || target.channelId} / ${target.name} (${remoteId}${target.sessionId == null ? '' : ', #' + target.sessionId})`,
            ...(input.action === 'send_file'
                ? { file: (await files.locateFile(input.path!)).name, path: input.path }
                : { text: input.text }),
        } };
    }

    return { tool, approvalPreview };
}
