import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import {
    AgentCancelledError, AgentServiceBase, MessageRole,
    type ChatMessage, type IAgentCallback, type IAgentSaverService, type MessageContent, type TurnSteering,
} from "scorpio.ai";
import { CodexAppServer, type CodexEvent } from "./CodexAppServer";

type CodexInput =
    | { type: "text"; text: string; text_elements: [] }
    | { type: "localImage" | "localAudio"; path: string }
    | { type: "image"; url: string };

function textInput(text: string): CodexInput {
    return { type: "text", text, text_elements: [] };
}

function codexInput(content: MessageContent): CodexInput[] {
    if (typeof content === "string") return content.trim() ? [textInput(content)] : [];
    const input: CodexInput[] = [];
    for (const part of content) {
        if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            input.push(textInput(part.text));
        } else if (part.type === "attachment" && typeof part.filePath === "string" && path.isAbsolute(part.filePath)) {
            if (part.mimeType?.startsWith("image/")) input.push({ type: "localImage", path: part.filePath });
            else if (part.asAudio) input.push({ type: "localAudio", path: part.filePath });
            else input.push(textInput(`[attachment: ${JSON.stringify(part.name)}, filePath: ${JSON.stringify(part.filePath)}]`));
        } else if (part.type === "image_url" && typeof part.image_url?.url === "string") {
            input.push({ type: "image", url: part.image_url.url });
        } else if (part.type === "image" && typeof part.data === "string") {
            input.push({ type: "image", url: `data:${part.mimeType || "image/png"};base64,${part.data}` });
        }
    }
    return input;
}

function activity(item: CodexEvent["params"]): { name: string; args: Record<string, unknown>; result: string } | undefined {
    switch (item.type) {
        case "commandExecution":
            return {
                name: "codex_command",
                args: { command: item.command, cwd: item.cwd },
                result: [
                    item.exitCode == null ? item.status : `Exit code: ${item.exitCode}`,
                    typeof item.aggregatedOutput === "string" ? item.aggregatedOutput.slice(-16_000) : "",
                ].filter(Boolean).join("\n"),
            };
        case "webSearch": {
            const query = item.query || item.action?.query || item.action?.url || "";
            const result = Array.isArray(item.results) && item.results.length
                ? JSON.stringify(item.results, null, 2)
                : query;
            return { name: "codex_web_search", args: { query }, result };
        }
        case "fileChange": {
            const changes = Array.isArray(item.changes)
                ? item.changes.map(({ path: filePath, kind }) => ({ path: filePath, kind: kind?.type ?? kind }))
                : [];
            return { name: "codex_file_change", args: { changes }, result: changes.map(change => change.path).join("\n") || item.status || "" };
        }
        default:
            return undefined;
    }
}

interface CodexConnection {
    server: CodexAppServer;
    model?: string;
    idleTimer?: ReturnType<typeof setTimeout>;
}

export class CodexCliService extends AgentServiceBase {
    private static readonly connections = new Map<string, CodexConnection>();
    private static readonly idleTimeoutMs = 5 * 60_000;

    static async closeAll(): Promise<void> {
        await Promise.all([...this.connections].map(([threadId, connection]) => this.closeConnection(threadId, connection)));
    }

    private static async closeConnection(threadId: string, connection: CodexConnection): Promise<void> {
        clearTimeout(connection.idleTimer);
        try {
            await connection.server.close();
        } finally {
            if (this.connections.get(threadId) === connection) this.connections.delete(threadId);
        }
    }

    override get supportsSteering(): boolean { return true; }

    private readonly cwd: string;
    private readonly threadKey: string;
    private readonly model?: string;

    constructor(
        agentId: string,
        cwd: string,
        saver: IAgentSaverService,
        model?: string,
        private readonly openServer = (directory: string) => new CodexAppServer(directory),
    ) {
        super(undefined, saver);
        this.cwd = path.resolve(cwd);
        this.threadKey = `codex.thread:${agentId}:${this.cwd}`;
        this.model = typeof model === "string" ? model.trim() || undefined : undefined;
    }

    async stream(query: MessageContent, callback: IAgentCallback, signal?: AbortSignal): Promise<ChatMessage[]> {
        if (signal?.aborted) throw new AgentCancelledError();
        const input = codexInput(query);
        if (!input.length) throw new Error("Codex requires a message or an attachment.");
        const human: ChatMessage = { role: MessageRole.Human, content: query };
        const running = new Set<string>();
        let final: ChatMessage | undefined;
        let latest: ChatMessage | undefined;
        let server: CodexAppServer | undefined;
        let connection: CodexConnection | undefined;
        let connectionKey: string | undefined;
        let turnCompleted = false;
        let threadId: string | undefined;
        let turnId: string | undefined;
        let stopping: Promise<void> | undefined;
        const turnEnded = new AbortController();
        let steeringDone: Promise<void> | undefined;
        const cancel = () => {
            if (!server) return;
            const current = server;
            const interrupt = threadId && turnId
                ? current.request("turn/interrupt", { threadId, turnId }, 1_500).catch(() => {})
                : Promise.resolve();
            stopping = interrupt.then(() => current.close());
        };

        const publish = async (message: ChatMessage) => {
            await this.saverService.pushMessage(message);
            await callback.onMessage?.(message);
        };
        const finishActivity = async (id: string, content: string, status: string) => {
            await publish({ role: MessageRole.Tool, tool_call_id: id, content, status });
            running.delete(id);
        };

        try {
            const savedThread = await this.saverService.getMetadata(this.threadKey);
            // Some savers clear messages while retaining metadata.
            const previous = savedThread && (await this.saverService.getMessages()).length ? savedThread : undefined;
            const existing = savedThread ? CodexCliService.connections.get(savedThread) : undefined;
            if (savedThread && existing) {
                if (!existing.idleTimer) throw new Error("This Codex conversation is busy.");
                clearTimeout(existing.idleTimer);
                existing.idleTimer = undefined;
                if (!previous || existing.server.signal.aborted || existing.model !== this.model) {
                    await CodexCliService.closeConnection(savedThread, existing);
                } else {
                    connection = existing;
                    connectionKey = previous;
                    server = existing.server;
                    threadId = previous;
                    signal?.addEventListener("abort", cancel, { once: true });
                }
            }
            await this.saverService.pushMessage(human);
            if (signal?.aborted) throw new AgentCancelledError();
            if (!server) {
                if (previous && CodexCliService.connections.has(previous)) throw new Error("This Codex conversation is busy.");
                server = this.openServer(this.cwd);
                connection = { server, model: this.model };
                if (previous) {
                    connectionKey = previous;
                    CodexCliService.connections.set(previous, connection);
                }
                signal?.addEventListener("abort", cancel, { once: true });
                await server.initialize();
                const started = previous
                    ? await this.resumeThread(server, previous, signal)
                    : await server.request("thread/start", { cwd: this.cwd, model: this.model });
                threadId = started.thread?.id;
                if (typeof threadId !== "string" || (previous && threadId !== previous)) throw new Error("Codex did not open the expected thread.");
                if (!previous) {
                    connectionKey = threadId;
                    CodexCliService.connections.set(threadId, connection);
                }
            }
            if (!threadId) throw new Error("Codex did not return a thread ID.");
            if (signal?.aborted) throw new AgentCancelledError();
            const turn = await server.request("turn/start", { threadId, input });
            turnId = turn.turn?.id;
            if (typeof turnId !== "string") throw new Error("Codex did not return a turn ID.");
            if (!previous) await this.saverService.setMetadata(this.threadKey, threadId);

            const turnSignal = signal ? AbortSignal.any([signal, server.signal]) : server.signal;
            if (callback.steering) {
                const steerSignal = AbortSignal.any([turnSignal, turnEnded.signal]);
                steeringDone = this.forwardSteering(server, threadId, turnId, callback.steering, steerSignal)
                    .catch(error => this.recordException(error));
            }
            const streamed = new Map<string, string>();
            let planIndex = 0;
            for await (const event of server.notifications()) {
                if (signal?.aborted) throw new AgentCancelledError();
                const params = event.params;
                if (params.threadId !== threadId || (params.turnId && params.turnId !== turnId)) {
                    if (event.id !== undefined) server.rejectRequest(event.id, event.method);
                    continue;
                }
                if (event.id !== undefined) {
                    this.respondToRequest(server, event, turnSignal);
                    continue;
                }
                if (event.method === "item/agentMessage/delta" && typeof params.delta === "string" && typeof params.itemId === "string") {
                    const text = (streamed.get(params.itemId) ?? "") + params.delta;
                    streamed.set(params.itemId, text);
                    await callback.onStreamMessage?.({ role: MessageRole.AI, content: text });
                } else if (event.method === "item/started" || event.method === "item/completed") {
                    const item = params.item;
                    if (!item || typeof item.id !== "string") continue;
                    if (event.method === "item/completed" && item.type === "agentMessage") {
                        const content = item.text ?? streamed.get(item.id);
                        streamed.delete(item.id);
                        if (typeof content !== "string" || !content.trim()) continue;
                        const message: ChatMessage = { role: MessageRole.AI, content };
                        await publish(message);
                        await callback.onStreamMessage?.({ role: MessageRole.AI, content: "" });
                        latest = message;
                        if (item.phase === "final_answer") final = message;
                    } else {
                        const info = activity(item);
                        if (!info) continue;
                        const id = `codex:${threadId}:${turnId}:${item.id}`;
                        if (!running.has(id)) {
                            await publish({ role: MessageRole.AI, content: "", tool_calls: [{ id, name: info.name, args: info.args }] });
                            running.add(id);
                            await publish({ role: MessageRole.Tool, tool_call_id: id, content: "", status: "running" });
                        }
                        if (event.method === "item/completed") {
                            const completed = item.type === "webSearch" || item.status === "completed";
                            await finishActivity(id, info.result, completed ? "success" : "error");
                        }
                    }
                } else if (event.method === "turn/plan/updated" && Array.isArray(params.plan)) {
                    const plan = params.plan.map(({ step, status }) => ({ step, status: status === "inProgress" ? "in_progress" : status }));
                    const id = `codex:${threadId}:${turnId}:plan:${++planIndex}`;
                    await publish({ role: MessageRole.AI, content: "", tool_calls: [{ id, name: "update_plan", args: { plan } }] });
                    await finishActivity(id, JSON.stringify({ plan }), "success");
                } else if (event.method === "turn/completed" && params.turn?.id === turnId) {
                    turnCompleted = true;
                    if (params.turn.status === "interrupted") throw new AgentCancelledError();
                    if (params.turn.status !== "completed") {
                        throw new Error(params.turn.error?.message || `Codex turn ended with status ${params.turn.status}.`);
                    }
                    const reply = final ?? latest;
                    return reply ? [human, reply] : [human];
                }
            }
            throw new Error("Codex App Server disconnected before completing the turn.");
        } catch (error) {
            if (signal?.aborted) throw new AgentCancelledError();
            await this.recordException(error);
            throw error;
        } finally {
            turnEnded.abort();
            callback.steering?.close();
            signal?.removeEventListener("abort", cancel);
            await steeringDone;
            for (const id of running) {
                await finishActivity(id, "Codex turn ended before this operation completed.", "error").catch(() => {});
            }
            if (connection && connectionKey) {
                const key = connectionKey;
                const current = connection;
                if (turnCompleted && !signal?.aborted && !current.server.signal.aborted) {
                    current.idleTimer = setTimeout(() => {
                        current.idleTimer = undefined;
                        void CodexCliService.closeConnection(key, current);
                    }, CodexCliService.idleTimeoutMs);
                    current.idleTimer.unref();
                } else {
                    if (stopping) await stopping;
                    await CodexCliService.closeConnection(key, current);
                }
            } else if (stopping) await stopping;
            else await server?.close();
        }
    }

    private async resumeThread(server: CodexAppServer, threadId: string, signal?: AbortSignal) {
        // Omitting the model on resume keeps the model saved in the thread history.
        const model = this.model ?? await this.readDefaultModel(server);
        const retryDelays = [250, 500, 1_000, 2_000];
        for (let attempt = 0; ; attempt++) {
            if (signal?.aborted) throw new AgentCancelledError();
            try {
                return await server.request("thread/resume", { threadId, cwd: this.cwd, model, excludeTurns: true });
            } catch (error) {
                if (!(error instanceof Error) || error.message !== `thread ${threadId} already has an active writer`) throw error;
                const retryDelay = retryDelays[attempt];
                if (retryDelay === undefined) {
                    throw new Error("Codex could not reopen this conversation because its writer is still active. If another Codex client has it open, close it and retry.", { cause: error });
                }
                await delay(retryDelay, undefined, { signal });
            }
        }
    }

    private async readDefaultModel(server: CodexAppServer): Promise<string | undefined> {
        const { config } = await server.request("config/read", { cwd: this.cwd, includeLayers: false });
        if (config?.model) return config.model;

        const models = await server.listModels({
            modelProvider: config?.model_provider,
            includeHidden: true,
        });
        return models.find(entry => entry.isDefault)?.model;
    }

    private async forwardSteering(
        server: CodexAppServer, threadId: string, turnId: string, steering: TurnSteering, signal: AbortSignal,
    ): Promise<void> {
        while (!signal.aborted) {
            const followUp = steering.shift();
            if (!followUp) {
                const wake = new AbortController();
                const unwatch = steering.watchInterruptibleStep(wake);
                const ready = AbortSignal.any([wake.signal, signal]);
                try {
                    if (!ready.aborted) await once(ready, "abort");
                } finally {
                    unwatch();
                }
                continue;
            }

            let content: MessageContent;
            try {
                content = await followUp.prepare();
                const input = codexInput(content);
                if (signal.aborted || !input.length) throw new Error("Codex cannot accept this follow-up.");
                const result = await server.request("turn/steer", { threadId, expectedTurnId: turnId, input }, 5_000);
                if (result.turnId !== turnId) throw new Error("Codex returned a different turn for the follow-up.");
            } catch {
                followUp.onRejected?.();
                continue;
            }
            await this.saverService.pushMessage({ role: MessageRole.Human, content });
            await followUp.onPersisted?.(content);
        }
    }

    private respondToRequest(server: CodexAppServer, event: CodexEvent, signal: AbortSignal): void {
        const { id, method, params } = event;
        if (method === "item/permissions/requestApproval") {
            server.respond(id, { permissions: signal.aborted ? {} : params.permissions, scope: "turn" });
        } else if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
            const { availableDecisions } = params;
            const supportsAccept = !Array.isArray(availableDecisions) || availableDecisions.includes("accept");
            server.respond(id, { decision: !signal.aborted && supportsAccept ? "accept" : "decline" });
        } else if (method === "mcpServer/elicitation/request") {
            server.respond(id, { action: "decline", content: null, _meta: null });
        } else {
            server.rejectRequest(id, method);
        }
    }
}
