import { z } from "zod";
import { AskQuestionType, parseAskToolParams, type AskAnswers } from "channel.base";
import { contentToString, MessageRole, resolveMessageAttachments, type ChatMessage, type IModelService, type MessageContent } from "scorpio.ai";
import type { PendingAsk } from "./PendingAsk";

const FollowUpSchema = z.object({
    action: z.enum(['clarify', 'answer', 'cancel', 'replace']),
    reply: z.string().trim(),
    answers: z.array(z.object({ index: z.number().int(), values: z.array(z.string().trim().min(1)) })).optional(),
    form: z.object({
        title: z.string().optional(),
        questions: z.array(z.object({
            type: z.enum(['radio', 'checkbox', 'input']),
            label: z.string(),
            options: z.array(z.string()).optional(),
            placeholder: z.string().optional(),
        })),
    }).optional(),
});

const instructions = [
    'Handle a new user message while a form is awaiting their answer. Use the form and conversation as context.',
    'Default to clarify. Answer follow-up questions in the user’s language, acknowledge new context, or ask the user to complete any missing answers. Keep the form open when intent is ambiguous.',
    'Use answer only when the latest message clearly finalizes answers to every current question, possibly referring to earlier messages. Use zero-based question indexes and exact option labels. A question, a suggestion, or an undecided preference is not a final answer.',
    'Use cancel only when the user explicitly cancels this question or the pending task. Use replace only when the user clearly changes what needs to be asked or the available options, and provide the entire updated form.',
    'Provide a short user-facing reply in the latest message’s language for clarify, cancel, and replace. Never claim to have run any tools or resumed the task.',
].join('\n');

function validateAnswers(
    ask: PendingAsk, entries: z.infer<typeof FollowUpSchema>['answers'], input: MessageContent,
): AskAnswers | undefined {
    if (entries?.length !== ask.params.questions.length || new Set(entries.map(entry => entry.index)).size !== entries.length) return;
    const text = contentToString(input).normalize().toLowerCase();
    const answers: AskAnswers = {};
    for (const { index, values } of entries) {
        const question = ask.params.questions[index];
        if (!question || !values.length || new Set(values).size !== values.length) return;
        if (question.type !== AskQuestionType.Checkbox && values.length !== 1) return;
        if (question.type !== AskQuestionType.Input && values.some(value =>
            !question.options.includes(value) && !text.includes(value.normalize().toLowerCase())
        )) return;
        answers[index] = question.type === AskQuestionType.Checkbox ? values : values[0];
    }
    return answers;
}

export async function interpretAskFollowUp(
    model: IModelService, ask: PendingAsk, history: readonly ChatMessage[], input: MessageContent, signal: AbortSignal,
) {
    const recent = history
        .filter(message => message.role === MessageRole.Human || message.role === MessageRole.AI)
        .map(({ role, content }) => ({ role, content: contentToString(content).trim().slice(0, 2_000) }))
        .filter(message => message.content)
        .slice(-8);
    const result = FollowUpSchema.parse(await model.invokeStructured(FollowUpSchema, [
        { role: MessageRole.System, content: instructions },
        {
            role: MessageRole.Human,
            content: JSON.stringify({ form: ask.params, recentConversation: recent }),
        },
        { role: MessageRole.Human, content: await resolveMessageAttachments(input, !!model.getLLMInfo().vision) },
    ], { signal, strict: false }));
    signal.throwIfAborted();

    if (result.action === 'answer') {
        const answers = validateAnswers(ask, result.answers, input);
        if (answers) return { action: 'answer' as const, answers };
        throw new Error('The chat response did not provide valid answers to the pending questions.');
    }
    if (!result.reply) throw new Error('The follow-up response did not include a reply.');
    if (result.action === 'replace') {
        const params = parseAskToolParams(result.form);
        if (params && JSON.stringify(params) !== JSON.stringify(ask.params)) {
            return { action: 'replace' as const, reply: result.reply, params };
        }
    }
    return { action: result.action === 'cancel' ? 'cancel' as const : 'clarify' as const, reply: result.reply };
}
