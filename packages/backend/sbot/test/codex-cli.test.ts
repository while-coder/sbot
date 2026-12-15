import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
    AgentCancelledError, AgentMemorySaver, IAgentSaverService, MessageRole,
    ReActAgentService, ToolApproval, TurnSteering, type ChatMessage, type IModelService,
} from "scorpio.ai";
import { CodexAppServer } from "../src/Agent/CodexAppServer";
import { CodexCliService } from "../src/Agent/CodexCliService";

const appServerScript = String.raw`
const { createInterface } = require("node:readline");
const { writeFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const send = value => console.log(JSON.stringify(value));
const answer = (request, result = {}) => send({ id: request.id, result });
let threadId;
const emit = (method, params = {}) => send({ method, params: { threadId, turnId: "turn", ...params } });
const complete = text => {
    emit("item/agentMessage/delta", { itemId: "reply", delta: text });
    emit("item/completed", { item: { type: "agentMessage", id: "reply", text, phase: "final_answer" } });
    emit("turn/completed", { turn: { id: "turn", status: "completed" } });
};
createInterface({ input: process.stdin }).on("line", line => {
    const message = JSON.parse(line);
    switch (message.method) {
        case "initialize":
            answer(message);
            break;
        case "initialized":
            break;
        case "thread/start":
        case "thread/resume":
            assert.equal(message.params.cwd, process.cwd());
            assert.equal(message.params.dynamicTools, undefined);
            threadId = message.params.threadId || String(process.pid);
            answer(message, { thread: { id: threadId } });
            break;
        case "turn/start": {
            const input = message.params.input[0].text;
            assert.equal(message.params.tools, undefined);
            answer(message, { turn: { id: "turn" } });
            emit("item/agentMessage/delta", { threadId: "other", itemId: "reply", delta: "unrelated" });
            if (input === "cancel") {
                emit("item/agentMessage/delta", { itemId: "reply", delta: "cancel now" });
                break;
            }
            if (input === "steer") break;
            emit("turn/plan/updated", { plan: [{ step: "Verify", status: "inProgress" }] });
            emit("item/started", { item: { id: "search", type: "webSearch", query: "sample search", action: null, results: null } });
            emit("item/completed", { item: { id: "search", type: "webSearch", query: "sample search", action: null, results: null } });
            emit("item/started", { item: { id: "cmd", type: "commandExecution", command: "echo test", cwd: process.cwd() } });
            send({
                id: "permission", method: "item/commandExecution/requestApproval",
                params: { threadId, turnId: "turn", itemId: "cmd", command: "echo test" },
            });
            break;
        }
        case "turn/steer": {
            const { threadId: requestedThread, expectedTurnId, input } = message.params;
            assert.equal(requestedThread, threadId);
            assert.equal(expectedTurnId, "turn");
            if (input[0].text === "reject") {
                send({ id: message.id, error: { code: -32602, message: "Turn already closed for this input" } });
                break;
            }
            if (input[0].text === "first") {
                answer(message, { turnId: "turn" });
                break;
            }
            if (input[0].text === "second") assert.equal(input[1].type, "localImage");
            complete("steered:" + input[0].text);
            setTimeout(() => answer(message, { turnId: "turn" }), 25);
            break;
        }
        case "turn/interrupt":
            assert.deepEqual(message.params, { threadId, turnId: "turn" });
            writeFileSync("interrupted", "yes");
            answer(message);
            emit("turn/completed", { turn: { id: "turn", status: "interrupted" } });
            break;
        default: {
            assert.equal(message.id, "permission");
            assert.ok(["accept", "decline"].includes(message.result.decision));
            const text = "answer:" + threadId;
            emit("item/completed", { item: {
                id: "cmd", type: "commandExecution", exitCode: 0, status: "completed", aggregatedOutput: message.result.decision,
            } });
            complete(text);
        }
    }
});
`;

const openServer = (cwd: string) => new CodexAppServer(cwd, process.execPath, ["-e", appServerScript]);

test("Codex remembers its thread, publishes activity and asks for one-time approval", async t => {
    const cwd = await mkdtemp(join(tmpdir(), "sbot-codex-test-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const saver = new AgentMemorySaver();
    const service = () => new CodexCliService("coding", cwd, saver, openServer);
    const output: string[] = [];
    const first = await service().stream("first", {
        onStreamMessage: async message => { output.push(String(message.content)); },
        approveExternalTool: async call => {
            assert.equal(call.approvalOnce, true);
            assert.equal(call.args.command, "echo test");
            return ToolApproval.Allow;
        },
    });
    const reply = first.at(-1)?.content;
    assert.match(String(reply), /^answer:\d+$/);
    assert.deepEqual(output, [reply, ""]);
    const second = await service().stream("second", {});
    assert.equal(second.at(-1)?.content, reply);
    const history = await saver.getMessages();
    assert.ok(history.some(message => message.content === "Exit code: 0\naccept"));
    assert.ok(history.some(message => message.content === "Exit code: 0\ndecline"));
    assert.ok(history.some(message => message.tool_calls?.[0].name === "update_plan"));
    const search = history.flatMap(message => message.tool_calls ?? []).find(call => call.name === "codex_web_search");
    assert.deepEqual(search?.args, { query: "sample search" });
    assert.ok(history.some(message => message.tool_call_id === search?.id && message.status === "success" && message.content === "sample search"));
    await saver.clearMessages();
    const reset = await service().stream("after clear", {});
    assert.notEqual(reset.at(-1)?.content, reply);
});

test("cancelling a Codex turn sends an interrupt before shutdown", async t => {
    const cwd = await mkdtemp(join(tmpdir(), "sbot-codex-cancel-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const service = new CodexCliService("coding", cwd, new AgentMemorySaver(), openServer);
    const controller = new AbortController();
    await assert.rejects(service.stream("cancel", {
        onStreamMessage: async () => { controller.abort(); },
    }, controller.signal), AgentCancelledError);
    assert.equal(await readFile(join(cwd, "interrupted"), "utf8"), "yes");
});

test("Codex steers the active turn and saves only acknowledged follow-ups", async t => {
    const cwd = await mkdtemp(join(tmpdir(), "sbot-codex-steer-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const saver = new AgentMemorySaver();
    const service = new CodexCliService("coding", cwd, saver, openServer);
    const steering = new TurnSteering();
    const status: string[] = [];
    const second = [
        { type: "text", text: "second" },
        { type: "attachment", name: "image.png", mimeType: "image/png", filePath: join(cwd, "image.png") },
    ];
    steering.offer({ prepare: () => "reject", onRejected: () => { status.push("rejected"); } });
    steering.offer({ prepare: () => "first", onPersisted: () => { status.push("first"); } });
    steering.offer({ prepare: () => second, onPersisted: () => { status.push("second"); } });
    const result = await service.stream("steer", { steering }, AbortSignal.timeout(5_000));
    assert.equal(result.at(-1)?.content, "steered:second");
    assert.deepEqual(status, ["rejected", "first", "second"]);
    const inputs = (await saver.getMessages()).filter(message => message.role === MessageRole.Human);
    assert.deepEqual(inputs.map(message => message.content), ["steer", "first", second]);
    assert.equal(steering.offer({ prepare: () => "late" }), false);
});

test("ReAct can steer a running Codex task and collect its result and stream", async t => {
    const cwd = await mkdtemp(join(tmpdir(), "sbot-codex-react-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const saver = new AgentMemorySaver();
    const reply = (content: string, name?: string, args?: Record<string, unknown>): ChatMessage => ({
        role: MessageRole.AI, content, tool_calls: name && args ? [{ id: name, name, args }] : undefined,
    });
    const model: IModelService = {
        config: { model: "test", provider: "test", apiKey: "", baseURL: "" },
        getLLMInfo: () => ({
            toolCall: true, vision: false, reasoning: false, temperature: false, structuredOutput: false, fromCatalog: false,
        }),
        bindTools: () => {},
        invoke: async () => assert.fail("unexpected invoke"),
        invokeStructured: async () => assert.fail("unexpected structured invoke"),
        dispose: async () => {},
        async stream(history) {
            assert.ok(Array.isArray(history));
            const tool = history.filter(message => message.role === MessageRole.Tool).at(-1);
            let result: ChatMessage;
            if (!tool) {
                result = reply("", "spawn_agent", { agentId: "coding", task: "steer" });
            } else if (tool.tool_call_id === "spawn_agent" || tool.tool_call_id === "send_input") {
                const taskId = /task_id: ([\da-f-]+)/.exec(JSON.stringify(tool.content))?.[1];
                assert.ok(taskId);
                if (tool.tool_call_id === "spawn_agent") {
                    result = reply("", "send_input", { taskId, message: "from parent" });
                } else {
                    assert.match(JSON.stringify(tool.content), /status: steering/);
                    result = reply("", "wait_agent", { taskIds: [taskId] });
                }
            } else {
                assert.equal(tool.tool_call_id, "wait_agent");
                assert.match(JSON.stringify(tool.content), /steered:from parent/);
                result = reply("delegated");
            }
            return (async function* () { yield result; })();
        },
    };
    const react = new ReActAgentService(
        model, [{ id: "coding", desc: "Codex CLI" }],
        async (id, container) => {
            await delay(30);
            return new CodexCliService(id, cwd, container.resolve(IAgentSaverService), openServer);
        },
        "{agents}", "", cwd, 1, [], [], saver,
    );
    const events: Array<{ thinkId: string; content: ChatMessage["content"] }> = [];
    try {
        const messages = await react.stream("delegate", {
            onTaskStreamMessage: async (thinkId, message) => { events.push({ thinkId, content: message.content }); },
        }, AbortSignal.timeout(5_000));
        assert.equal(messages.at(-1)?.content, "delegated");
        assert.equal(events[0]?.content, "steered:from parent");
        assert.equal(events[1]?.content, "");
        const history = await saver.getThink(events[0].thinkId);
        assert.ok(history.some(row => row.message.content === events[0].content));
    } finally {
        await react.dispose();
    }
});
