"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.interpretAskFollowUp = interpretAskFollowUp;
const zod_1 = require("zod");
const channel_base_1 = require("channel.base");
const scorpio_ai_1 = require("scorpio.ai");
const FollowUpSchema = zod_1.z.object({
    action: zod_1.z.enum(['clarify', 'answer', 'cancel', 'replace']),
    reply: zod_1.z.string().trim(),
    answers: zod_1.z.array(zod_1.z.object({ index: zod_1.z.number().int(), values: zod_1.z.array(zod_1.z.string().trim().min(1)) })).optional(),
    form: zod_1.z.object({
        title: zod_1.z.string().optional(),
        questions: zod_1.z.array(zod_1.z.object({
            type: zod_1.z.enum(['radio', 'checkbox', 'input']),
            label: zod_1.z.string(),
            options: zod_1.z.array(zod_1.z.string()).optional(),
            placeholder: zod_1.z.string().optional(),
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
function validateAnswers(ask, entries, input) {
    if (entries?.length !== ask.params.questions.length || new Set(entries.map(entry => entry.index)).size !== entries.length)
        return;
    const text = (0, scorpio_ai_1.contentToString)(input).normalize().toLowerCase();
    const answers = {};
    for (const { index, values } of entries) {
        const question = ask.params.questions[index];
        if (!question || !values.length || new Set(values).size !== values.length)
            return;
        if (question.type !== channel_base_1.AskQuestionType.Checkbox && values.length !== 1)
            return;
        if (question.type !== channel_base_1.AskQuestionType.Input && values.some(value => !question.options.includes(value) && !text.includes(value.normalize().toLowerCase())))
            return;
        answers[index] = question.type === channel_base_1.AskQuestionType.Checkbox ? values : values[0];
    }
    return answers;
}
async function interpretAskFollowUp(model, ask, history, input, signal) {
    const recent = history
        .filter(message => message.role === scorpio_ai_1.MessageRole.Human || message.role === scorpio_ai_1.MessageRole.AI)
        .map(({ role, content }) => ({ role, content: (0, scorpio_ai_1.contentToString)(content).trim().slice(0, 2_000) }))
        .filter(message => message.content)
        .slice(-8);
    const result = FollowUpSchema.parse(await model.invokeStructured(FollowUpSchema, [
        { role: scorpio_ai_1.MessageRole.System, content: instructions },
        {
            role: scorpio_ai_1.MessageRole.Human,
            content: JSON.stringify({ form: ask.params, recentConversation: recent }),
        },
        { role: scorpio_ai_1.MessageRole.Human, content: await (0, scorpio_ai_1.resolveMessageAttachments)(input, !!model.getLLMInfo().vision) },
    ], { signal, strict: false }));
    signal.throwIfAborted();
    if (result.action === 'answer') {
        const answers = validateAnswers(ask, result.answers, input);
        if (answers)
            return { action: 'answer', answers };
        throw new Error('The chat response did not provide valid answers to the pending questions.');
    }
    if (!result.reply)
        throw new Error('The follow-up response did not include a reply.');
    if (result.action === 'replace') {
        const params = (0, channel_base_1.parseAskToolParams)(result.form);
        if (params && JSON.stringify(params) !== JSON.stringify(ask.params)) {
            return { action: 'replace', reply: result.reply, params };
        }
    }
    return { action: result.action === 'cancel' ? 'cancel' : 'clarify', reply: result.reply };
}
