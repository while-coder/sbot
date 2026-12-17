"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CodexCliService = void 0;
const node_events_1 = require("node:events");
const node_path_1 = __importDefault(require("node:path"));
const scorpio_ai_1 = require("scorpio.ai");
const CodexAppServer_1 = require("./CodexAppServer");
function textInput(text) {
    return { type: "text", text, text_elements: [] };
}
function codexInput(content) {
    if (typeof content === "string")
        return content.trim() ? [textInput(content)] : [];
    const input = [];
    for (const part of content) {
        if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            input.push(textInput(part.text));
        }
        else if (part.type === "attachment" && typeof part.filePath === "string" && node_path_1.default.isAbsolute(part.filePath)) {
            if (part.mimeType?.startsWith("image/"))
                input.push({ type: "localImage", path: part.filePath });
            else if (part.asAudio)
                input.push({ type: "localAudio", path: part.filePath });
            else
                input.push(textInput(`[attachment: ${JSON.stringify(part.name)}, filePath: ${JSON.stringify(part.filePath)}]`));
        }
        else if (part.type === "image_url" && typeof part.image_url?.url === "string") {
            input.push({ type: "image", url: part.image_url.url });
        }
        else if (part.type === "image" && typeof part.data === "string") {
            input.push({ type: "image", url: `data:${part.mimeType || "image/png"};base64,${part.data}` });
        }
    }
    return input;
}
function activity(item) {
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
class CodexCliService extends scorpio_ai_1.AgentServiceBase {
    openServer;
    get supportsSteering() { return true; }
    cwd;
    threadKey;
    constructor(agentId, cwd, saver, openServer = (directory) => new CodexAppServer_1.CodexAppServer(directory)) {
        super(undefined, saver);
        this.openServer = openServer;
        this.cwd = node_path_1.default.resolve(cwd);
        this.threadKey = `codex.thread:${agentId}:${this.cwd}`;
    }
    async stream(query, callback, signal) {
        if (signal?.aborted)
            throw new scorpio_ai_1.AgentCancelledError();
        const input = codexInput(query);
        if (!input.length)
            throw new Error("Codex requires a message or an attachment.");
        const human = { role: scorpio_ai_1.MessageRole.Human, content: query };
        const running = new Set();
        let final;
        let latest;
        let server;
        let threadId;
        let turnId;
        let stopping;
        const turnEnded = new AbortController();
        let steeringDone;
        const cancel = () => {
            if (!server)
                return;
            const current = server;
            const interrupt = threadId && turnId
                ? current.request("turn/interrupt", { threadId, turnId }, 1_500).catch(() => { })
                : Promise.resolve();
            stopping = interrupt.then(() => current.close());
        };
        const publish = async (message) => {
            await this.saverService.pushMessage(message);
            await callback.onMessage?.(message);
        };
        const finishActivity = async (id, content, status) => {
            await publish({ role: scorpio_ai_1.MessageRole.Tool, tool_call_id: id, content, status });
            running.delete(id);
        };
        try {
            const savedThread = await this.saverService.getMetadata(this.threadKey);
            // Some savers clear messages while retaining metadata.
            const previous = savedThread && (await this.saverService.getMessages()).length ? savedThread : undefined;
            await this.saverService.pushMessage(human);
            if (signal?.aborted)
                throw new scorpio_ai_1.AgentCancelledError();
            server = this.openServer(this.cwd);
            signal?.addEventListener("abort", cancel, { once: true });
            await server.initialize();
            const started = previous
                ? await server.request("thread/resume", { threadId: previous, cwd: this.cwd, excludeTurns: true })
                : await server.request("thread/start", { cwd: this.cwd });
            threadId = started.thread?.id;
            if (typeof threadId !== "string" || (previous && threadId !== previous))
                throw new Error("Codex did not open the expected thread.");
            if (signal?.aborted)
                throw new scorpio_ai_1.AgentCancelledError();
            const turn = await server.request("turn/start", { threadId, input });
            turnId = turn.turn?.id;
            if (typeof turnId !== "string")
                throw new Error("Codex did not return a turn ID.");
            if (!previous)
                await this.saverService.setMetadata(this.threadKey, threadId);
            const approvalSignal = signal ? AbortSignal.any([signal, server.signal]) : server.signal;
            if (callback.steering) {
                const steerSignal = AbortSignal.any([approvalSignal, turnEnded.signal]);
                steeringDone = this.forwardSteering(server, threadId, turnId, callback.steering, steerSignal)
                    .catch(error => this.recordException(error));
            }
            const streamed = new Map();
            let planIndex = 0;
            for await (const event of server.notifications()) {
                if (signal?.aborted)
                    throw new scorpio_ai_1.AgentCancelledError();
                const params = event.params;
                if (params.threadId !== threadId || (params.turnId && params.turnId !== turnId)) {
                    if (event.id !== undefined)
                        server.rejectRequest(event.id, event.method);
                    continue;
                }
                if (event.id !== undefined) {
                    await this.approve(server, event, callback, approvalSignal);
                    continue;
                }
                if (event.method === "item/agentMessage/delta" && typeof params.delta === "string" && typeof params.itemId === "string") {
                    const text = (streamed.get(params.itemId) ?? "") + params.delta;
                    streamed.set(params.itemId, text);
                    await callback.onStreamMessage?.({ role: scorpio_ai_1.MessageRole.AI, content: text });
                }
                else if (event.method === "item/started" || event.method === "item/completed") {
                    const item = params.item;
                    if (!item || typeof item.id !== "string")
                        continue;
                    if (event.method === "item/completed" && item.type === "agentMessage") {
                        const content = item.text ?? streamed.get(item.id);
                        streamed.delete(item.id);
                        if (typeof content !== "string" || !content.trim())
                            continue;
                        const message = { role: scorpio_ai_1.MessageRole.AI, content };
                        await publish(message);
                        await callback.onStreamMessage?.({ role: scorpio_ai_1.MessageRole.AI, content: "" });
                        latest = message;
                        if (item.phase === "final_answer")
                            final = message;
                    }
                    else {
                        const info = activity(item);
                        if (!info)
                            continue;
                        const id = `codex:${threadId}:${turnId}:${item.id}`;
                        if (!running.has(id)) {
                            await publish({ role: scorpio_ai_1.MessageRole.AI, content: "", tool_calls: [{ id, name: info.name, args: info.args }] });
                            running.add(id);
                            await publish({ role: scorpio_ai_1.MessageRole.Tool, tool_call_id: id, content: "", status: "running" });
                        }
                        if (event.method === "item/completed") {
                            const completed = item.type === "webSearch" || item.status === "completed";
                            await finishActivity(id, info.result, completed ? "success" : "error");
                        }
                    }
                }
                else if (event.method === "turn/plan/updated" && Array.isArray(params.plan)) {
                    const plan = params.plan.map(({ step, status }) => ({ step, status: status === "inProgress" ? "in_progress" : status }));
                    const id = `codex:${threadId}:${turnId}:plan:${++planIndex}`;
                    await publish({ role: scorpio_ai_1.MessageRole.AI, content: "", tool_calls: [{ id, name: "update_plan", args: { plan } }] });
                    await finishActivity(id, JSON.stringify({ plan }), "success");
                }
                else if (event.method === "turn/completed" && params.turn?.id === turnId) {
                    if (params.turn.status === "interrupted")
                        throw new scorpio_ai_1.AgentCancelledError();
                    if (params.turn.status !== "completed") {
                        throw new Error(params.turn.error?.message || `Codex turn ended with status ${params.turn.status}.`);
                    }
                    const reply = final ?? latest;
                    return reply ? [human, reply] : [human];
                }
            }
            throw new Error("Codex App Server disconnected before completing the turn.");
        }
        catch (error) {
            if (signal?.aborted)
                throw new scorpio_ai_1.AgentCancelledError();
            await this.recordException(error);
            throw error;
        }
        finally {
            turnEnded.abort();
            callback.steering?.close();
            signal?.removeEventListener("abort", cancel);
            await steeringDone;
            if (stopping)
                await stopping;
            else
                await server?.close();
            for (const id of running) {
                await finishActivity(id, "Codex turn ended before this operation completed.", "error").catch(() => { });
            }
        }
    }
    async forwardSteering(server, threadId, turnId, steering, signal) {
        while (!signal.aborted) {
            const followUp = steering.shift();
            if (!followUp) {
                const wake = new AbortController();
                const unwatch = steering.watchInterruptibleStep(wake);
                const ready = AbortSignal.any([wake.signal, signal]);
                try {
                    if (!ready.aborted)
                        await (0, node_events_1.once)(ready, "abort");
                }
                finally {
                    unwatch();
                }
                continue;
            }
            let content;
            try {
                content = await followUp.prepare();
                const input = codexInput(content);
                if (signal.aborted || !input.length)
                    throw new Error("Codex cannot accept this follow-up.");
                const result = await server.request("turn/steer", { threadId, expectedTurnId: turnId, input }, 5_000);
                if (result.turnId !== turnId)
                    throw new Error("Codex returned a different turn for the follow-up.");
            }
            catch {
                followUp.onRejected?.();
                continue;
            }
            await this.saverService.pushMessage({ role: scorpio_ai_1.MessageRole.Human, content });
            await followUp.onPersisted?.(content);
        }
    }
    async approve(server, event, callback, signal) {
        const { id, method, params } = event;
        const kind = method === "item/commandExecution/requestApproval" ? "command"
            : method === "item/fileChange/requestApproval" ? "file_change"
                : method === "item/permissions/requestApproval" ? "permissions"
                    : undefined;
        if (!kind) {
            if (method === "mcpServer/elicitation/request")
                server.respond(id, { action: "decline", content: null, _meta: null });
            else
                server.rejectRequest(id, method);
            return;
        }
        const { command, cwd, reason, grantRoot, permissions, networkApprovalContext, availableDecisions } = params;
        const approval = await callback.approveExternalTool?.({
            id: params.itemId,
            name: `codex_${kind}`,
            approvalOnce: true,
            args: Object.fromEntries(Object.entries({ command, cwd, reason, grantRoot, permissions, networkApprovalContext, availableDecisions })
                .filter(([, value]) => value != null)),
        }, signal);
        const allowed = !signal.aborted && approval !== undefined && approval !== scorpio_ai_1.ToolApproval.Deny;
        if (kind === "permissions") {
            server.respond(id, { permissions: allowed ? permissions : {}, scope: "turn" });
        }
        else {
            const supportsAccept = !Array.isArray(availableDecisions) || availableDecisions.includes("accept");
            server.respond(id, { decision: allowed && supportsAccept ? "accept" : "decline" });
        }
    }
}
exports.CodexCliService = CodexCliService;
