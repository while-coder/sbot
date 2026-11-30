import { z } from "zod";
import { createAgentTool, createErrorResult } from "scorpio.ai";

export enum AskQuestionType {
  Radio    = "radio",
  Checkbox = "checkbox",
  Input    = "input",
}

interface AskQuestionBase {
  label: string;
}

export interface RadioQuestion extends AskQuestionBase {
  type: AskQuestionType.Radio;
  options: string[];
}

export interface CheckboxQuestion extends AskQuestionBase {
  type: AskQuestionType.Checkbox;
  options: string[];
}

export interface InputQuestion extends AskQuestionBase {
  type: AskQuestionType.Input;
  placeholder?: string;
}

export type AskQuestion = RadioQuestion | CheckboxQuestion | InputQuestion;

export interface AskToolParams {
  title?: string;
  questions: AskQuestion[];
}

export type AskResponse = Record<string, string | string[]>;

export type AskAnswers = Record<string, string | string[] | boolean | undefined>;

export const ASK_TOOL_NAME = "_ask";

const questionLabel = z.string().trim().min(1);
const askSchema = z.object({
  title: z.string().trim().optional(),
  questions: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal(AskQuestionType.Radio), label: questionLabel, options: z.array(questionLabel).min(2) }),
    z.object({ type: z.literal(AskQuestionType.Checkbox), label: questionLabel, options: z.array(questionLabel).min(1) }),
    z.object({ type: z.literal(AskQuestionType.Input), label: questionLabel, placeholder: z.string().optional() }),
  ])).min(1),
});

export function parseAskToolParams(args: unknown): AskToolParams | undefined {
  const result = askSchema.safeParse(args);
  if (!result.success) return;
  if (new Set(result.data.questions.map(q => q.label)).size !== result.data.questions.length) return;
  return result.data;
}

export function createAskTool() {
  return createAgentTool({
    name: ASK_TOOL_NAME,
    description: "Ask the user for information needed to continue. Use this tool alone in a model response. Give each question a distinct label.",
    schema: askSchema,
    func: async () => createErrorResult("Invalid ask questions or the channel cannot wait for an answer."),
  });
}
