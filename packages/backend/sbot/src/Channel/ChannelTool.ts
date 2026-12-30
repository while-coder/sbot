import type { ChannelDirectory, ChannelSearchResult } from 'channel.base';
import type { createChannelFiles } from './ChannelFiles';
import { createAgentTool, createSuccessResult, createTextContent, type ChatToolCall } from 'scorpio.ai';
import { z } from 'zod';
import type { ChannelManager } from './ChannelManager';

type Channels = Pick<ChannelManager, 'getChannelIds' | 'listChannelTargets' | 'getChannel' | 'getService' | 'sendTextToSession' | 'sendFileToSession'>;
type Target = Awaited<ReturnType<Channels['listChannelTargets']>>[number];

export interface PersonalDirectory extends ChannelDirectory {
    label: string;
    matches(channel: ReturnType<Channels['getChannel']>): boolean;
    accepts(remoteId: string): boolean;
    sendText?(id: string, text: string, signal: AbortSignal): Promise<unknown>;
    sendFile?(id: string, file: { buffer: Buffer; originalname: string }, signal: AbortSignal): Promise<unknown>;
}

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

export function createChannelTool(channels: Channels, connection: AbortSignal, files: ReturnType<typeof createChannelFiles>, personal?: PersonalDirectory) {
    const key = (channelId: string, remoteId: string) => JSON.stringify([channelId, remoteId]);
    const names = new Map<string, string>();
    // Only a channel's own lookup can establish a new destination for its bot.
    const discovered = new Map<string, ChannelDirectory>();

    function personalAccount(channelId: string) {
        return personal?.matches(channels.getChannel(channelId)) ? personal : undefined;
    }

    function describe(channelId: string, remoteId: string, row?: Target) {
        const channel = channels.getChannel(channelId);
        const user = personalAccount(channelId);
        const id = key(channelId, remoteId);
        const current = channels.getService(channelId);
        const service = row || discovered.get(id) === current ? current : undefined;
        return {
            sessionId: row?.id, remoteId,
            name: row?.sessionName || row?.autoSessionName || names.get(id) || remoteId,
            channelId, channel: channel?.name, platform: channel?.type,
            senders: [
                ...(service?.sendTextToSession ? ['channel'] : []),
                ...(user?.sendText && user.accepts(remoteId) ? ['user'] : []),
            ],
            fileSenders: [
                ...(service?.sendFileToSession ? ['channel'] : []),
                ...(user?.sendFile && user.accepts(remoteId) ? ['user'] : []),
            ],
        };
    }

    async function search(input: Input, signal: AbortSignal) {
        const rows = await channels.listChannelTargets(input.channelId ? { channelId: input.channelId } : {});
        const keyword = input.query?.trim();
        const query = keyword?.toLowerCase();
        const saved = new Map(rows.map(row => [key(row.channelId, row.sessionId), row]));
        const matches = new Map<string, { channelId: string; remoteId: string }>();
        for (const row of rows) {
            const channel = channels.getChannel(row.channelId);
            if (query && ![row.id, row.sessionId, row.sessionName, row.autoSessionName, row.channelId, channel?.name, channel?.type]
                .some(value => String(value ?? '').toLowerCase().includes(query))) continue;
            matches.set(key(row.channelId, row.sessionId), { channelId: row.channelId, remoteId: row.sessionId });
        }
        const warnings: string[] = [];
        if (keyword && !input.localOnly) {
            const ids = input.channelId ? [input.channelId] : channels.getChannelIds();
            const lookups = new Map<ChannelDirectory, Promise<ChannelSearchResult[]>>();
            async function lookup(directory: ChannelDirectory, channelId: string, query: string) {
                try {
                    return await directory.searchSessions?.(query, signal, message => warnings.push(message)) ?? [];
                } catch {
                    warnings.push(`Remote search failed for channel ${channelId}`);
                    return [];
                }
            }
            const sources = [];
            for (const channelId of ids) {
                for (const directory of [channels.getService(channelId), personalAccount(channelId)]) {
                    if (!directory?.searchSessions) continue;
                    const pending = lookups.get(directory) ?? lookup(directory, channelId, keyword);
                    lookups.set(directory, pending);
                    sources.push({ channelId, directory, pending });
                }
            }
            // Lookups run concurrently. Merge in channel order so offsets stay stable.
            for (const { channelId, directory, pending } of sources) {
                const results = await pending;
                signal.throwIfAborted();
                for (const { remoteId, name } of results) {
                    const id = key(channelId, remoteId);
                    if (directory !== personal) discovered.set(id, directory);
                    if (name) names.set(id, name);
                    matches.set(id, { channelId, remoteId });
                }
            }
        }
        const offset = input.offset ?? 0;
        const items = [...matches.entries()].slice(offset, offset + 50)
            .map(([id, item]) => describe(item.channelId, item.remoteId, saved.get(id)));
        const nextOffset = offset + items.length < matches.size ? offset + items.length : undefined;
        return { items, nextOffset, warnings: warnings.length ? warnings : undefined };
    }

    async function resolve(input: Input) {
        const isFile = input.action === 'send_file';
        if (!(isFile ? input.path : input.text)?.trim()) throw new Error('Missing message text or file path');
        const [row] = input.sessionId == null ? [] : await channels.listChannelTargets({ id: input.sessionId });
        if (input.sessionId != null && (!row || (input.channelId && input.channelId !== row.channelId)
            || (input.remoteId && input.remoteId !== row.sessionId))) throw new Error('Channel session not found');
        const channelId = row?.channelId ?? input.channelId;
        const remoteId = row?.sessionId ?? input.remoteId;
        if (!channelId || !remoteId || (!row && !discovered.has(key(channelId, remoteId)) && !personalAccount(channelId)?.accepts(remoteId))) {
            throw new Error('Use a saved sessionId or an authorized channelId and remoteId');
        }
        const target = describe(channelId, remoteId, row);
        const sender = input.sender ?? 'channel';
        if (!(isFile ? target.fileSenders : target.senders).includes(sender)) throw new Error('Sender unavailable for this conversation');
        return { target, sender, remoteId };
    }

    const tool = createAgentTool({
        name: 'channel',
        description: 'Search saved sessions across all channels plus available remote directories and send a text notification (send) or a file (send_file). Search first, clarify ambiguous matches, then send to one saved sessionId or a remote channelId + remoteId. Each send needs confirmation.',
        schema,
        async func(input: Input, ctx) {
            const signal = ctx?.signal ? AbortSignal.any([connection, ctx.signal]) : connection;
            signal.throwIfAborted();
            if (input.action === 'search') {
                return createSuccessResult(createTextContent(JSON.stringify(await search(input, signal))));
            }
            const { target, sender, remoteId } = await resolve(input);
            const file = input.action === 'send_file' ? await files.read(input.path!) : undefined;
            signal.throwIfAborted();
            if (sender === 'user') {
                if (file) await personal!.sendFile!(remoteId, file, signal);
                else await personal!.sendText!(remoteId, input.text!, signal);
            } else if (target.sessionId == null) {
                const service = channels.getService(target.channelId);
                if (!service || service !== discovered.get(key(target.channelId, remoteId))) {
                    throw new Error('Channel changed. Search again before sending.');
                }
                if (file) await service.sendFileToSession!(remoteId, file.buffer, file.originalname);
                else await service.sendTextToSession!(remoteId, input.text!);
            } else {
                const result = file
                    ? await channels.sendFileToSession(target.sessionId, file.buffer, file.originalname)
                    : await channels.sendTextToSession(target.sessionId, input.text!);
                if (!result.ok) throw new Error(result.error);
            }
            return createSuccessResult(createTextContent(JSON.stringify({ channelId: target.channelId, sessionId: target.sessionId, remoteId: target.remoteId, sender, submitted: true })));
        },
    });

    async function approvalPreview(call: ChatToolCall): Promise<ChatToolCall | undefined> {
        const input = schema.parse(call.args);
        if (input.action === 'search') return;
        const { target, sender, remoteId } = await resolve(input);
        return { ...call, approvalOnce: true, args: {
            sender: sender === 'user' ? personal!.label : target.channel || target.channelId,
            recipient: `${target.channel || target.channelId} / ${target.name} (${remoteId}${target.sessionId == null ? '' : ', #' + target.sessionId})`,
            ...(input.action === 'send_file'
                ? { file: (await files.locateFile(input.path!)).name, path: input.path }
                : { text: input.text }),
        } };
    }

    return { tool, approvalPreview };
}
