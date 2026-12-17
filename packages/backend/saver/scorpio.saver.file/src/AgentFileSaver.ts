import { appendFile, mkdir, readFile, rename, rmdir, truncate, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
    MessageKind,
    formatSaverError,
    type IAgentSaverService,
    type ChatMessage,
    type StoredMessage,
    type NewStoredMessage,
    type ChatMessageOptions,
    type SaverLogger,
    type SaverLoggerService,
} from "scorpio.saver";

interface ThreadInfo {
    metadata: Record<string, string>;
}

type MessageScope = { type: "think" | "task"; id: string };

interface MessageEntry {
    type: "message";
    scope?: MessageScope;
    message: StoredMessage;
    compactedIds?: number[];
}

interface TaskMetadataEntry {
    type: "taskMetadata";
    taskId: string;
    key: string;
    value: string;
}

type TranscriptEntry = MessageEntry | TaskMetadataEntry | { type: "nextId"; nextId: number };

interface Transcript {
    messages: StoredMessage[];
    thinks: Map<string, StoredMessage[]>;
    tasks: Map<string, StoredMessage[]>;
    taskMetadata: Map<string, Map<string, string>>;
    nextId: number;
    completeBytes?: number;
}

async function ignoreMissing<T>(operation: Promise<T>): Promise<T | undefined> {
    try {
        return await operation;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}

async function replaceFile(path: string, content: string): Promise<void> {
    const temporaryPath = `${path}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, path);
    } catch (error) {
        await unlink(temporaryPath).catch(() => {});
        throw error;
    }
}

export class AgentFileSaver implements IAgentSaverService {
    private readonly logger?: SaverLogger;
    private readonly infoPath: string;
    private readonly transcriptPath: string;
    private info?: ThreadInfo;
    private infoExists = false;
    private transcript?: Transcript;
    private queue = Promise.resolve();

    constructor(private readonly directory: string, loggerService?: SaverLoggerService) {
        this.infoPath = join(directory, "info.json");
        this.transcriptPath = join(directory, "messages.jsonl");
        this.logger = loggerService?.getLogger("AgentFileSaver");
    }

    private run<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.queue.then(operation);
        this.queue = result.then(() => {}, () => {});
        return result;
    }

    private async loadInfo(): Promise<ThreadInfo> {
        if (this.info) return this.info;
        const content = await ignoreMissing(readFile(this.infoPath, "utf8"));
        this.info = content === undefined ? { metadata: {} } : JSON.parse(content) as ThreadInfo;
        this.infoExists = content !== undefined;
        return this.info;
    }

    private async saveInfo(info: ThreadInfo): Promise<void> {
        await mkdir(this.directory, { recursive: true });
        await replaceFile(this.infoPath, JSON.stringify(info, null, 2) + "\n");
        this.info = info;
        this.infoExists = true;
    }

    private async loadTranscript(): Promise<Transcript> {
        if (this.transcript) return this.transcript;
        const transcript: Transcript = {
            messages: [],
            thinks: new Map(),
            tasks: new Map(),
            taskMetadata: new Map(),
            nextId: 1,
        };
        const content = await ignoreMissing(readFile(this.transcriptPath));
        if (content) {
            // An interrupted append can leave an incomplete last line.
            const completeBytes = content.lastIndexOf(0x0a) + 1;
            for (const line of content.toString("utf8", 0, completeBytes).split("\n")) {
                if (line.trim()) this.applyEntry(transcript, JSON.parse(line) as TranscriptEntry);
            }
            if (completeBytes !== content.length) transcript.completeBytes = completeBytes;
        }
        this.transcript = transcript;
        return transcript;
    }

    private applyEntry(transcript: Transcript, entry: TranscriptEntry): void {
        switch (entry.type) {
            case "message": {
                const { scope, message, compactedIds } = entry;
                let messages = transcript.messages;
                if (scope) {
                    const streams = scope.type === "think" ? transcript.thinks : transcript.tasks;
                    messages = streams.get(scope.id) ?? [];
                    streams.set(scope.id, messages);
                }
                if (compactedIds?.length) {
                    const ids = new Set(compactedIds);
                    for (const record of messages) {
                        if (ids.has(record.id)) record.kind = MessageKind.Archive;
                    }
                }
                messages.push(message);
                transcript.nextId = Math.max(transcript.nextId, message.id + 1);
                break;
            }
            case "taskMetadata": {
                const metadata = transcript.taskMetadata.get(entry.taskId) ?? new Map<string, string>();
                metadata.set(entry.key, entry.value);
                transcript.taskMetadata.set(entry.taskId, metadata);
                break;
            }
            case "nextId":
                transcript.nextId = Math.max(transcript.nextId, entry.nextId);
                break;
            default:
                throw new Error("Unknown file saver transcript entry");
        }
    }

    private async appendEntry(transcript: Transcript, entry: TranscriptEntry): Promise<void> {
        const line = JSON.stringify(entry) + "\n";
        if (!this.infoExists) {
            const info = await this.loadInfo();
            if (!this.infoExists) await this.saveInfo(info);
        }
        try {
            if (transcript.completeBytes !== undefined) {
                await truncate(this.transcriptPath, transcript.completeBytes);
                transcript.completeBytes = undefined;
            }
            await appendFile(this.transcriptPath, line, "utf8");
        } catch (error) {
            this.transcript = undefined;
            throw error;
        }
        this.applyEntry(transcript, entry);
    }

    private saveMessage(message: NewStoredMessage, scope?: MessageScope, compactedIds?: number[]): Promise<void> {
        return this.run(async () => {
            const transcript = await this.loadTranscript();
            await this.appendEntry(transcript, {
                type: "message",
                scope,
                message: { ...message, id: transcript.nextId, createdAt: Math.floor(Date.now() / 1000) },
                compactedIds,
            });
        });
    }

    private visibleMessages(messages: StoredMessage[], includeAll: boolean): StoredMessage[] {
        return includeAll ? [...messages] : messages.filter(message => message.kind === MessageKind.Normal);
    }

    async pushMessage(message: ChatMessage, options?: ChatMessageOptions): Promise<void> {
        await this.saveMessage({
            message,
            thinkId: options?.thinkId,
            taskId: options?.taskId,
            kind: options?.kind ?? MessageKind.Normal,
        });
    }

    async getAllMessages(includeAll = false): Promise<StoredMessage[]> {
        return this.run(async () => this.visibleMessages((await this.loadTranscript()).messages, includeAll));
    }

    async getMessages(): Promise<ChatMessage[]> {
        return (await this.getAllMessages()).map(record => record.message);
    }

    async applyCompaction(compactedIds: number[], summary: NewStoredMessage): Promise<void> {
        if (compactedIds.length) await this.saveMessage(summary, undefined, compactedIds);
    }

    async clearMessages(): Promise<void> {
        await this.run(async () => {
            const retired = `${this.directory}.${randomUUID()}.tmp`;
            await ignoreMissing(rename(this.directory, retired));
            this.info = undefined;
            this.infoExists = false;
            this.transcript = undefined;
            try {
                await ignoreMissing(unlink(join(retired, "info.json")));
                await ignoreMissing(unlink(join(retired, "messages.jsonl")));
                await ignoreMissing(rmdir(retired));
            } catch (error) {
                this.logger?.warn(`Failed to remove cleared saver at ${retired}: ${formatSaverError(error)}`);
            }
        });
    }

    async getThink(thinkId: string): Promise<StoredMessage[]> {
        return this.run(async () => [...((await this.loadTranscript()).thinks.get(thinkId) ?? [])]);
    }

    async pushThinkMessage(thinkId: string, message: ChatMessage, options?: ChatMessageOptions): Promise<void> {
        await this.saveMessage(
            { message, thinkId: options?.thinkId, kind: options?.kind ?? MessageKind.Normal },
            { type: "think", id: thinkId },
        );
    }

    async getMetadata(key: string): Promise<string | undefined> {
        return this.run(async () => {
            const { metadata } = await this.loadInfo();
            return Object.hasOwn(metadata, key) ? metadata[key] : undefined;
        });
    }

    async setMetadata(key: string, value: string): Promise<void> {
        await this.run(async () => {
            const { metadata } = await this.loadInfo();
            await this.saveInfo({ metadata: { ...metadata, [key]: value } });
        });
    }

    async getTaskMessages(taskId: string, includeAll = false): Promise<StoredMessage[]> {
        return this.run(async () => this.visibleMessages((await this.loadTranscript()).tasks.get(taskId) ?? [], includeAll));
    }

    async pushTaskMessage(taskId: string, message: ChatMessage, options?: ChatMessageOptions): Promise<void> {
        await this.saveMessage(
            { message, thinkId: options?.thinkId, kind: options?.kind ?? MessageKind.Normal },
            { type: "task", id: taskId },
        );
    }

    async applyTaskCompaction(taskId: string, compactedIds: number[], summary: NewStoredMessage): Promise<void> {
        await this.saveMessage(summary, { type: "task", id: taskId }, compactedIds);
    }

    async clearTask(taskId: string): Promise<void> {
        await this.run(async () => {
            const transcript = await this.loadTranscript();
            if (!transcript.tasks.has(taskId) && !transcript.taskMetadata.has(taskId)) return;

            // Rewrite only for deletion, so cleared task messages and metadata leave the transcript.
            const messagesById: MessageEntry[] = transcript.messages.map(message => ({ type: "message", message }));
            for (const [id, messages] of transcript.thinks) {
                for (const message of messages) messagesById.push({ type: "message", scope: { type: "think", id }, message });
            }
            for (const [id, messages] of transcript.tasks) {
                if (id === taskId) continue;
                for (const message of messages) messagesById.push({ type: "message", scope: { type: "task", id }, message });
            }
            const entries: TranscriptEntry[] = messagesById.sort((a, b) => a.message.id - b.message.id);
            for (const [id, metadata] of transcript.taskMetadata) {
                if (id === taskId) continue;
                for (const [key, value] of metadata) entries.push({ type: "taskMetadata", taskId: id, key, value });
            }
            entries.push({ type: "nextId", nextId: transcript.nextId });
            await replaceFile(this.transcriptPath, entries.map(entry => JSON.stringify(entry) + "\n").join(""));
            transcript.tasks.delete(taskId);
            transcript.taskMetadata.delete(taskId);
            transcript.completeBytes = undefined;
        });
    }

    async getTaskMetadata(taskId: string, key: string): Promise<string | undefined> {
        return this.run(async () => (await this.loadTranscript()).taskMetadata.get(taskId)?.get(key));
    }

    async setTaskMetadata(taskId: string, key: string, value: string): Promise<void> {
        await this.run(async () => {
            await this.appendEntry(await this.loadTranscript(), { type: "taskMetadata", taskId, key, value });
        });
    }

    async dispose(): Promise<void> {
        await this.queue;
    }
}
