import type { createChannelFiles } from './ChannelFiles';
import { createAgentTool, createSuccessResult, createTextContent, type ChatToolCall } from 'scorpio.ai';
import { z } from 'zod';
import type { ChannelManager } from './ChannelManager';

const schema = z.object({
    action: z.enum(['search', 'send', 'send_file']),
    query: z.string().optional().describe('Search saved conversations and available remote directories by keyword. Omit to list saved sessions.'),
    channelId: z.string().optional().describe('Restrict search to one channel. Required for remote sends.'),
    localOnly: z.boolean().optional().describe('Keep the search query local to sbot.'),
    remoteId: z.string().optional().describe('For a remote result use its channelId and remoteId and an available sender instead of sessionId.'),
    offset: z.number().int().nonnegative().optional(),
    sessionId: z.number().int().optional().describe('For send, use the numeric sessionId returned by search.'),
    text: z.string().optional(),
    path: z.string().optional().describe('For send_file use a workspace-relative path or the exact filePath of an attachment from this conversation, up to 30 MB.'),
    sender: z.enum(['channel', 'user']).optional().describe('Default channel identity. Select user only for an explicitly requested personal message.'),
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
        description: 'Search saved sessions across all channels plus available remote directories and send a text notification (send) or a file (send_file). Search first, clarify ambiguous matches, then send to one saved sessionId or a remote channelId + remoteId. Each send needs confirmation.',
        schema,
        async func(input: Input, ctx) {
            const signal = ctx?.signal ? AbortSignal.any([connection, ctx.signal]) : connection;
            signal.throwIfAborted();
            if (input.action === 'search') {
                return createSuccessResult(createTextContent(JSON.stringify(await messaging.search(input, signal))));
            }
            const message = checkContent(input) ? { file: await files.read(input.path!) } : { text: input.text! };
            const result = await messaging.send(input, message, signal);
            return createSuccessResult(createTextContent(JSON.stringify(result)));
        },
    });

    async function approvalPreview(call: ChatToolCall): Promise<ChatToolCall | undefined> {
        const input = schema.parse(call.args);
        if (input.action === 'search') return;
        const { target, senderLabel, remoteId } = await messaging.resolve(input, checkContent(input));
        return { ...call, approvalOnce: true, args: {
            sender: senderLabel,
            recipient: `${target.channel || target.channelId} / ${target.name} (${remoteId}${target.sessionId == null ? '' : ', #' + target.sessionId})`,
            ...(input.action === 'send_file'
                ? { file: (await files.locateFile(input.path!)).name, path: input.path }
                : { text: input.text }),
        } };
    }

    return { tool, approvalPreview };
}
