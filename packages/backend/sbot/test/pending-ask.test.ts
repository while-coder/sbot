import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgendaAgentPlugin, AgendaService, AgendaSource, AgendaStore, AgendaTriggerKind } from "agent.agenda";
import { ASK_TOOL_NAME, AskQuestionType, createAskTool } from "channel.base";
import { MessageRole, SingleAgentService, ToolApproval, type ChatMessage, type IModelService } from "scorpio.ai";
import { AgentMemorySaver } from "scorpio.saver";
import { AgentFileSaver } from "scorpio.saver.file";
import { AgentSqliteSaver } from "scorpio.saver.sqlite";
import { loadPendingAsk, markPendingAsk, readPendingAsk, saveAskFollowUp, saveAskResult } from "../src/Processing/PendingAsk";
import { interpretAskFollowUp } from "../src/Processing/interpretAskFollowUp";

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
            const original = await loadPendingAsk(restoredSaver);
            assert.ok(original);
            await saveAskFollowUp(restoredSaver, original, { role: MessageRole.Human, content: "Can we also offer plain text?" });
            assert.equal((await loadPendingAsk(restoredSaver))?.id, original.id);
            assert.deepEqual((await restoredSaver.getMessages()).map(message => message.role), [MessageRole.Human, MessageRole.AI]);
            const replacement = await saveAskFollowUp(
                restoredSaver, original, { role: MessageRole.AI, content: "I added plain text." },
                { questions: [{ type: AskQuestionType.Radio, label: "Format", options: ["PDF", "Word", "Plain text"] }] },
            );
            const ask = await loadPendingAsk(restoredSaver);
            assert.ok(ask);
            assert.notEqual(ask.id, original.id);
            assert.equal(ask.id, replacement.id);
            assert.equal(ask.toolCallId, original.toolCallId);
            assert.equal(ask.followUps.length, 2);
            await assert.rejects(saveAskResult(restoredSaver, ask, { id: original.id, answers: { 0: "Word" }, receivedAt: Date.now() }), /does not match/);
            const result = await saveAskResult(restoredSaver, ask, { id: ask.id, answers: { 0: "PDF" }, receivedAt: Date.now() });
            assert.equal(result.tool_call_id, toolCall.id);
            assert.equal(result.content, '{"Format":"PDF"}');
            await restoredSaver.dispose();

            // Simulate another restart after the answer was written, before the model ran.
            const resumedSaver = new Saver(file);
            const answered = await loadPendingAsk(resumedSaver);
            assert.ok(answered?.result);
            assert.deepEqual(answered.params, replacement.params);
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

test("a clarification only writes a reply and an explicit answer can resume the ask", async () => {
    const saver = new AgentMemorySaver();
    const message: ChatMessage = { role: MessageRole.AI, content: "", tool_calls: [toolCall] };
    assert.ok(markPendingAsk(message, owner));
    await saver.pushMessage(message);
    const pending = await loadPendingAsk(saver);
    assert.ok(pending);
    const service = model(() => assert.fail("unexpected stream"));
    const signal = new AbortController().signal;
    service.invokeStructured = async <T>() => ({ action: "clarify", reply: "Word is editable." }) as T;
    assert.deepEqual(await interpretAskFollowUp(service, pending, [message], "Can I edit a Word file?", signal), {
        action: "clarify", reply: "Word is editable.",
    });
    assert.equal((await loadPendingAsk(saver))?.id, pending.id);

    service.invokeStructured = async <T>() => ({ action: "answer", reply: "", answers: [{ index: 0, values: ["Word"] }] }) as T;
    assert.deepEqual(await interpretAskFollowUp(service, pending, [message], "Use Word", signal), {
        action: "answer", answers: { 0: "Word" },
    });
    await saveAskResult(saver, pending, { id: pending.id, reason: "cancelled" });
    assert.equal(await loadPendingAsk(saver), undefined);
});

test("a saved reminder form can create and schedule an agenda without a sync model", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sbot-agenda-ask-"));
    const store = new AgendaStore(join(dir, "agenda.db"));
    const saver = new AgentMemorySaver();
    const reloaded: number[] = [];
    const agenda = new AgendaService(store, {
        reload: async id => { reloaded.push(id); },
        cancel: () => {},
    });
    const at = new Date(Date.now() + 60_000).toISOString();
    const args = {
        content: "打卡",
        schedule: { kind: AgendaTriggerKind.Absolute, at, message: "该打卡了" } as const,
    };
    const askMessage: ChatMessage = {
        role: MessageRole.AI, content: "", tool_calls: [{
            id: "ask-reminder",
            name: ASK_TOOL_NAME,
            args: { questions: [{ type: AskQuestionType.Input, label: "几点提醒？" }] },
        }],
    };
    await saver.pushMessage({ role: MessageRole.Human, content: "明天上午提醒我打卡" });
    assert.ok(markPendingAsk(askMessage, owner));
    await saver.pushMessage(askMessage);
    const pending = await loadPendingAsk(saver);
    assert.ok(pending);
    const formResult = await saveAskResult(saver, pending, {
        id: pending.id, answers: { 0: "10点" }, receivedAt: Date.now(),
    });

    const reminderModel = model(history => {
        const toolResult = history.find(message => message.tool_call_id === "create-reminder");
        if (toolResult) {
            assert.equal(toolResult.status, "success");
            assert.match(String(toolResult.content), /Created agenda #1: 打卡/);
            return { role: MessageRole.AI, content: "已创建打卡提醒" };
        }
        assert.equal(history.find(message => message.tool_call_id === "ask-reminder")?.content, '{"几点提醒？":"10点"}');
        return {
            role: MessageRole.AI, content: "",
            tool_calls: [{ id: "create-reminder", name: "agenda_create", args }],
        };
    });
    reminderModel.bindTools = tools => {
        assert.ok(tools.some(tool => tool.name === "agenda_create"));
    };
    const agent = new SingleAgentService(
        reminderModel, dir, owner.dbSessionId, [], [], undefined, saver,
        undefined, undefined, undefined, [new AgendaAgentPlugin(agenda)],
    );
    try {
        const messages = await agent.stream(formResult.content, {
            resumeFromHistory: true,
            executeTool: async () => ToolApproval.Allow,
        });
        assert.equal(messages.at(-1)?.content, "已创建打卡提醒");
        const items = await agenda.list();
        assert.equal(items.length, 1);
        assert.equal(items[0].source, AgendaSource.Tool);
        assert.equal(items[0].schedule.channelSessionId, owner.dbSessionId);
        assert.equal(items[0].schedule.nextFireAt, Date.parse(at));
        const replay = await agenda.create({ ...args, source: AgendaSource.Sync, channelSessionId: owner.dbSessionId });
        assert.equal(replay.created, false);
        assert.equal(replay.item.id, items[0].id);
        assert.deepEqual(reloaded, [items[0].id]);
    } finally {
        await agent.dispose();
        store.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});
