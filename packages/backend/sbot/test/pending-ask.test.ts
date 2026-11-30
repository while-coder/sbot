import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ASK_TOOL_NAME, AskQuestionType, createAskTool } from "channel.base";
import { MessageRole, SingleAgentService, type ChatMessage, type IModelService } from "scorpio.ai";
import { AgentMemorySaver } from "scorpio.saver";
import { AgentFileSaver } from "scorpio.saver.file";
import { AgentSqliteSaver } from "scorpio.saver.sqlite";
import { markPendingAsk, readPendingAsk, saveAskResult } from "../src/Processing/PendingAsk";

function model(callback: (history: ChatMessage[]) => ChatMessage): IModelService {
    return {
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
            return (async function* () { yield callback(history); })();
        },
    };
}

const toolCall = {
    id: "call-format",
    name: ASK_TOOL_NAME,
    args: { questions: [{ type: AskQuestionType.Radio, label: "Format", options: ["PDF", "Word"] }] },
};
const owner = { dbSessionId: 1, timeoutMs: 0, timeoutMessage: "Timed out", workPath: "workspace" };

for (const Saver of [AgentSqliteSaver, AgentFileSaver]) {
    test(`${Saver.name} restores an ask and resumes with the original tool call`, async () => {
        const dir = await mkdtemp(join(tmpdir(), "sbot-ask-"));
        const file = join(dir, "history");
        try {
            const firstSaver = new Saver(file);
            const first = new SingleAgentService(model(() => ({
                role: MessageRole.AI, content: "", tool_calls: [toolCall, { id: "side-effect", name: "write", args: {} }],
            })), dir, 1, [], [], undefined, firstSaver);
            await first.stream("Export the report", {
                turnTools: [createAskTool()],
                pauseAfterMessage: message => markPendingAsk(message, owner),
                onMessage: async () => {
                    const reader = new Saver(file);
                    const ask = readPendingAsk(await reader.getMessages());
                    await reader.dispose();
                    assert.equal(ask?.toolCallId, toolCall.id);
                    assert.equal(ask?.workPath, "workspace");
                },
                executeTool: async () => assert.fail("the tool batch should not run while waiting"),
            });
            await first.dispose();

            const restoredSaver = new Saver(file);
            const ask = readPendingAsk(await restoredSaver.getMessages());
            assert.ok(ask);
            const result = await saveAskResult(restoredSaver, ask, { id: ask.id, answers: { 0: "PDF" }, receivedAt: Date.now() });
            assert.equal(result.tool_call_id, toolCall.id);
            assert.equal(result.content, '{"Format":"PDF"}');
            await restoredSaver.dispose();

            // Simulate another restart after the answer was written, before the model ran.
            const resumedSaver = new Saver(file);
            const answered = readPendingAsk(await resumedSaver.getMessages());
            assert.ok(answered?.result);
            const existing = await saveAskResult(resumedSaver, answered, { id: ask.id, answers: { 0: "Word" }, receivedAt: Date.now() });
            assert.deepEqual(existing, result);
            const resumed = new SingleAgentService(model(history => {
                assert.deepEqual(history.map(message => message.role), [MessageRole.Human, MessageRole.AI, MessageRole.Tool, MessageRole.Tool]);
                assert.equal(history[2].tool_call_id, "side-effect");
                assert.equal(history[2].status, "error");
                assert.equal(history[3].tool_call_id, toolCall.id);
                assert.equal(history[3].content, result.content);
                return { role: MessageRole.AI, content: "Exporting as PDF" };
            }), dir, 1, [], [], undefined, resumedSaver);
            await resumed.stream(result.content, { resumeFromHistory: true });
            assert.equal(readPendingAsk(await resumedSaver.getMessages()), undefined);
            await resumed.dispose();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
}

test("an answer received after the saved deadline writes a timeout result", async () => {
    const saver = new AgentMemorySaver();
    const message: ChatMessage = { role: MessageRole.AI, content: "", tool_calls: [toolCall] };
    assert.ok(markPendingAsk(message, { ...owner, timeoutMs: 1_000 }));
    await saver.pushMessage(message);
    const ask = readPendingAsk(await saver.getMessages());
    assert.ok(ask?.deadline);
    const result = await saveAskResult(saver, ask, { id: ask.id, answers: { 0: "PDF" }, receivedAt: ask.deadline });
    assert.equal(result.status, "error");
    assert.equal(result.content, "Timed out");
});
