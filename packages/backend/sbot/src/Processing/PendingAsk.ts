import { randomUUID } from "node:crypto";
import { ASK_TOOL_NAME, parseAskToolParams, type AskAnswers, type AskInfo, type AskToolParams } from "channel.base";
import { MessageKind, MessageRole, type ChatMessage } from "scorpio.ai";
import type { IAgentSaverService } from "scorpio.saver";

const ASK_METADATA = "pendingAsk";
const ASK_FOLLOW_UP = "askFollowUp";
const ASK_CANCELLED = "askCancelled";

interface AskMetadata {
    id: string;
    dbSessionId: number;
    startedAt: number;
    deadline?: number;
    timeoutMessage: string;
    workPath?: string;
}

export type AskSubmission =
    | { id: string; answers: AskAnswers; receivedAt: number }
    | { id: string; reason: "timeout" | "cancelled" };

export function markPendingAsk(message: ChatMessage, owner: {
    dbSessionId: number;
    workPath?: string;
    timeoutMs: number;
    timeoutMessage: string;
}): boolean {
    const call = message.tool_calls?.find(call => call.name === ASK_TOOL_NAME && call.id && parseAskToolParams(call.args));
    if (!call?.id) return false;
    const startedAt = Date.now();
    const metadata: AskMetadata = {
        id: randomUUID(),
        dbSessionId: owner.dbSessionId,
        startedAt,
        deadline: owner.timeoutMs > 0 ? startedAt + owner.timeoutMs : undefined,
        timeoutMessage: owner.timeoutMessage,
        workPath: owner.workPath,
    };
    message.additional_kwargs = { ...message.additional_kwargs, [ASK_METADATA]: { ...metadata, toolCallId: call.id } };
    return true;
}

export function readPendingAsk(history: readonly ChatMessage[]) {
    // The last model message is still pending until another model message follows
    // it. Tool results at the end of history may already have survived a crash.
    let index = history.length - 1;
    while (index >= 0 && history[index].role === MessageRole.Tool) index--;
    const message = history[index];
    if (message?.role !== MessageRole.AI) return;
    const metadata = message.additional_kwargs?.[ASK_METADATA] as (AskMetadata & { toolCallId: string }) | undefined;
    if (!metadata) return;
    const call = message.tool_calls?.find(call => call.id === metadata.toolCallId && call.name === ASK_TOOL_NAME);
    const params = parseAskToolParams(call?.args);
    if (!params || !call?.id) return;
    const results = new Map(history.slice(index + 1).map(result => [result.tool_call_id, result]));
    const result = results.get(call.id);
    if (result?.additional_kwargs?.[ASK_CANCELLED]) return;
    return {
        ...metadata,
        originalId: metadata.id,
        params,
        result,
        remainingCalls: (message.tool_calls ?? []).filter(call => call.id && !results.has(call.id)),
    };
}

export type PendingAsk = NonNullable<ReturnType<typeof readPendingAsk>>;

export async function loadPendingAsk(saver: IAgentSaverService, history?: readonly ChatMessage[]) {
    const ask = readPendingAsk(history ?? await saver.getMessages());
    if (!ask) return;

    const followUps: ChatMessage[] = [];
    for (const { kind, message } of await saver.getAllMessages(true)) {
        const data = message.additional_kwargs?.[ASK_FOLLOW_UP];
        if (kind !== MessageKind.Command || data?.originalId !== ask.originalId) continue;
        followUps.push({ role: message.role, content: message.content });
        const replacement = parseAskToolParams(data.params);
        if (replacement && typeof data.id === 'string') {
            ask.id = data.id;
            ask.params = replacement;
        }
    }
    return { ...ask, followUps };
}

export async function saveAskFollowUp(
    saver: IAgentSaverService, ask: PendingAsk, message: ChatMessage, params?: AskToolParams,
): Promise<PendingAsk> {
    const updated = params ? { ...ask, id: randomUUID(), params } : ask;
    // Keep the tool call pending in model history. A replacement and its reply
    // are stored together, so reconnects resolve the same active form.
    const metadata = { originalId: ask.originalId, ...(params && { id: updated.id, params }) };
    await saver.pushMessage({
        ...message,
        additional_kwargs: { ...message.additional_kwargs, [ASK_FOLLOW_UP]: metadata },
    }, { kind: MessageKind.Command });
    return updated;
}

export function getAskInfo(ask: PendingAsk): AskInfo {
    return {
        id: ask.id,
        ...ask.params,
        startedAt: new Date(ask.startedAt),
        remainSec: ask.deadline ? Math.max(0, Math.ceil((ask.deadline - Date.now()) / 1000)) : 0,
    };
}

export async function saveAskResult(saver: IAgentSaverService, ask: PendingAsk, submission: AskSubmission): Promise<ChatMessage> {
    if (ask.id !== submission.id) throw new Error("Ask submission does not match the pending question.");
    if (ask.result) return ask.result;
    const reason = 'reason' in submission ? submission.reason
        : ask.deadline !== undefined && submission.receivedAt >= ask.deadline ? 'timeout' : undefined;
    let content = reason === 'cancelled'
        ? 'The user cancelled this question. Leave the pending work stopped until the user requests it again.'
        : ask.timeoutMessage;
    if (!reason && 'answers' in submission) {
        const answers = Object.fromEntries(ask.params.questions.flatMap<[string, string | string[]]>((question, index) => {
            const answer = submission.answers[String(index)];
            if (typeof answer === 'string' && answer.trim()) return [[question.label, answer]];
            if (Array.isArray(answer) && answer.length && answer.every(value => typeof value === 'string')) {
                return [[question.label, answer]];
            }
            return [];
        }));
        if (!Object.keys(answers).length) throw new Error('At least one answer is required.');
        content = JSON.stringify(answers);
    }

    // Other calls in the same response must have results before the model
    // can continue. Defer them so no side effects happen before the answer.
    for (const call of ask.remainingCalls) {
        if (call.id === ask.toolCallId) continue;
        await saver.pushMessage({
            role: MessageRole.Tool, tool_call_id: call.id, name: call.name, status: 'error',
            content: 'This tool call was deferred while waiting for the user. Call it again if needed.',
        });
    }
    const result: ChatMessage = {
        role: MessageRole.Tool, tool_call_id: ask.toolCallId, name: ASK_TOOL_NAME,
        content, ...(reason ? { status: 'error' } : {}),
        ...(reason === 'cancelled' ? { additional_kwargs: { [ASK_CANCELLED]: true } } : {}),
    };
    await saver.pushMessage(result);
    return result;
}
