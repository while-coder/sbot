"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.markPendingAsk = markPendingAsk;
exports.readPendingAsk = readPendingAsk;
exports.loadPendingAsk = loadPendingAsk;
exports.saveAskFollowUp = saveAskFollowUp;
exports.getAskInfo = getAskInfo;
exports.saveAskResult = saveAskResult;
const node_crypto_1 = require("node:crypto");
const channel_base_1 = require("channel.base");
const scorpio_ai_1 = require("scorpio.ai");
const ASK_METADATA = "pendingAsk";
const ASK_FOLLOW_UP = "askFollowUp";
const ASK_CANCELLED = "askCancelled";
function markPendingAsk(message, owner) {
    const call = message.tool_calls?.find(call => call.name === channel_base_1.ASK_TOOL_NAME && call.id && (0, channel_base_1.parseAskToolParams)(call.args));
    if (!call?.id)
        return false;
    const startedAt = Date.now();
    const metadata = {
        id: (0, node_crypto_1.randomUUID)(),
        dbSessionId: owner.dbSessionId,
        startedAt,
        deadline: owner.timeoutMs > 0 ? startedAt + owner.timeoutMs : undefined,
        timeoutMessage: owner.timeoutMessage,
        workPath: owner.workPath,
    };
    message.additional_kwargs = { ...message.additional_kwargs, [ASK_METADATA]: { ...metadata, toolCallId: call.id } };
    return true;
}
function readPendingAsk(history) {
    // The last model message is still pending until another model message follows
    // it. Tool results at the end of history may already have survived a crash.
    let index = history.length - 1;
    while (index >= 0 && history[index].role === scorpio_ai_1.MessageRole.Tool)
        index--;
    const message = history[index];
    if (message?.role !== scorpio_ai_1.MessageRole.AI)
        return;
    const metadata = message.additional_kwargs?.[ASK_METADATA];
    if (!metadata)
        return;
    const call = message.tool_calls?.find(call => call.id === metadata.toolCallId && call.name === channel_base_1.ASK_TOOL_NAME);
    const params = (0, channel_base_1.parseAskToolParams)(call?.args);
    if (!params || !call?.id)
        return;
    const results = new Map(history.slice(index + 1).map(result => [result.tool_call_id, result]));
    const result = results.get(call.id);
    if (result?.additional_kwargs?.[ASK_CANCELLED])
        return;
    return {
        ...metadata,
        originalId: metadata.id,
        params,
        result,
        remainingCalls: (message.tool_calls ?? []).filter(call => call.id && !results.has(call.id)),
    };
}
async function loadPendingAsk(saver, history) {
    const ask = readPendingAsk(history ?? await saver.getMessages());
    if (!ask)
        return;
    const followUps = [];
    for (const { kind, message } of await saver.getAllMessages(true)) {
        const data = message.additional_kwargs?.[ASK_FOLLOW_UP];
        if (kind !== scorpio_ai_1.MessageKind.Command || data?.originalId !== ask.originalId)
            continue;
        followUps.push({ role: message.role, content: message.content });
        const replacement = (0, channel_base_1.parseAskToolParams)(data.params);
        if (replacement && typeof data.id === 'string') {
            ask.id = data.id;
            ask.params = replacement;
        }
    }
    return { ...ask, followUps };
}
async function saveAskFollowUp(saver, ask, message, params) {
    const updated = params ? { ...ask, id: (0, node_crypto_1.randomUUID)(), params } : ask;
    // Keep the tool call pending in model history. A replacement and its reply
    // are stored together, so reconnects resolve the same active form.
    const metadata = { originalId: ask.originalId, ...(params && { id: updated.id, params }) };
    await saver.pushMessage({
        ...message,
        additional_kwargs: { ...message.additional_kwargs, [ASK_FOLLOW_UP]: metadata },
    }, { kind: scorpio_ai_1.MessageKind.Command });
    return updated;
}
function getAskInfo(ask) {
    return {
        id: ask.id,
        ...ask.params,
        startedAt: new Date(ask.startedAt),
        remainSec: ask.deadline ? Math.max(0, Math.ceil((ask.deadline - Date.now()) / 1000)) : 0,
    };
}
async function saveAskResult(saver, ask, submission) {
    if (ask.id !== submission.id)
        throw new Error("Ask submission does not match the pending question.");
    if (ask.result)
        return ask.result;
    const reason = 'reason' in submission ? submission.reason
        : ask.deadline !== undefined && submission.receivedAt >= ask.deadline ? 'timeout' : undefined;
    let content = reason === 'cancelled'
        ? 'The user cancelled this question. Leave the pending work stopped until the user requests it again.'
        : ask.timeoutMessage;
    if (!reason && 'answers' in submission) {
        const answers = Object.fromEntries(ask.params.questions.flatMap((question, index) => {
            const answer = submission.answers[String(index)];
            if (typeof answer === 'string' && answer.trim())
                return [[question.label, answer]];
            if (Array.isArray(answer) && answer.length && answer.every(value => typeof value === 'string')) {
                return [[question.label, answer]];
            }
            return [];
        }));
        if (!Object.keys(answers).length)
            throw new Error('At least one answer is required.');
        content = JSON.stringify(answers);
    }
    // Other calls in the same response must have results before the model
    // can continue. Defer them so no side effects happen before the answer.
    for (const call of ask.remainingCalls) {
        if (call.id === ask.toolCallId)
            continue;
        await saver.pushMessage({
            role: scorpio_ai_1.MessageRole.Tool, tool_call_id: call.id, name: call.name, status: 'error',
            content: 'This tool call was deferred while waiting for the user. Call it again if needed.',
        });
    }
    const result = {
        role: scorpio_ai_1.MessageRole.Tool, tool_call_id: ask.toolCallId, name: channel_base_1.ASK_TOOL_NAME,
        content, ...(reason ? { status: 'error' } : {}),
        ...(reason === 'cancelled' ? { additional_kwargs: { [ASK_CANCELLED]: true } } : {}),
    };
    await saver.pushMessage(result);
    return result;
}
