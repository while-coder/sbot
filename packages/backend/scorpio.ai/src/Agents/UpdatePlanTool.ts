import { createAgentTool } from 'scorpio.llm';
import { z } from 'zod';
import { createTextContent } from '../Tools/Core';

export const UPDATE_PLAN_TOOL_NAME = 'update_plan';

export const UPDATE_PLAN_PROMPT = [
    'Use update_plan for complex requests with several meaningful steps or when the user requests a checklist.',
    "Call it on its own to publish a short checklist in the user's language before starting the main work.",
    'Send the full checklist again when steps start or finish, when the plan changes, and before your final answer.',
    'Mark steps completed only when the expected work is verified.',
].join(' ');

const planStepSchema = z.object({
    step: z.string().trim().min(1).max(240),
    status: z.enum(['pending', 'in_progress', 'completed']),
});

export const updatePlanTool = createAgentTool({
    name: UPDATE_PLAN_TOOL_NAME,
    description: 'Publish the full current checklist for this request. Call it once per update. Use pending for upcoming steps, in_progress for work underway, and completed for verified steps.',
    schema: z.object({ plan: z.array(planStepSchema).min(1).max(20) }),
    func: async ({ plan }) => ({ content: [createTextContent(JSON.stringify({ plan }))] }),
});
