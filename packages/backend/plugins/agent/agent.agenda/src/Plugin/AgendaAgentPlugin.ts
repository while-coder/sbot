import {
    createAgentTool,
    createErrorResult,
    MessageRole,
    type AgentPluginContext,
    type AgentTool,
    type AgentTurn,
    type IAgentPlugin,
} from "scorpio.ai";
import { z } from "zod";
import { AgendaRenderMode, formatAgendaXml } from "../format";
import { DEFAULT_LIST_LIMIT } from "../limits";
import type { IAgendaService } from "../Service/IAgendaService";
import { AgendaScheduleSchema } from "../triggerSchemas";
import { AgendaPriority, AgendaSource, AgendaStatus } from "../types";

const CREATE_TOOL_NAME = "agenda_create";

const createSchema = z.object({
    content: z.string().trim().min(1).describe("Short task title in the user's language."),
    priority: z.enum(AgendaPriority).optional(),
    schedule: AgendaScheduleSchema.describe(
        "One schedule. For a one-time reminder use absolute with an ISO datetime and explicit timezone offset. "
        + "For recurring tasks use a fixed interval. Use window for selected weekdays and local time ranges. "
        + "Set message to the text to deliver at run time. Use action=invoke for scheduled AI work, or omit it for a reminder.",
    ),
});

/** Agent-facing adapter for the Agenda capability. */
export class AgendaAgentPlugin implements IAgentPlugin {
    readonly name = "agenda";
    readonly inheritToSubAgent = false;

    constructor(private readonly service: IAgendaService) {}

    getStaticSystemPrompt(): string | undefined {
        if (!this.service.syncEnabled) return undefined;
        return "Agenda sync can handle explicit requests to delete a pending scheduled task or clear all pending tasks in the current agenda profile after this turn. "
            + "For these requests, say they will be processed by agenda sync and that the result is pending. "
            + "Ask for clarification if the target is ambiguous. Do not claim that deletion has already succeeded.";
    }

    getTools(ctx: AgentPluginContext): AgentTool[] {
        const createTool = createAgentTool({
            name: CREATE_TOOL_NAME,
            description: "Create a scheduled reminder or AI task for the current conversation. "
                + "Use this when the user explicitly requests a reminder or scheduled task and the timing and content are known, "
                + "including after the user submits a clarification form. Ask for any missing details. "
                + "Create one item per distinct reminder or task, not one item per occurrence, weekday, or time range. "
                + "For weekdays 10:00–12:00 and 14:00–19:00 every 30 minutes, call once with "
                + 'every={"amount":30,"unit":"minute"} and window={"weekdays":[1,2,3,4,5],"ranges":[{"start":"10:00","end":"12:00"},{"start":"14:00","end":"19:00"}]}. '
                + "Use the user's time zone when known. If the requested cadence cannot be represented, clarify instead of expanding it into separate items. "
                + "Confirm creation only after the tool succeeds.",
            schema: createSchema,
            func: async (args: z.infer<typeof createSchema>) => {
                const { item, created } = await this.service.create({
                    ...args,
                    source: AgendaSource.Tool,
                    channelSessionId: ctx.channelSessionId,
                });
                const result = created ? "Created" : "Already scheduled";
                return `${result} agenda #${item.id}: ${item.content}\n\n${formatAgendaXml(item, AgendaRenderMode.Echo)}`;
            },
        });
        const listTool = createAgentTool({
            name: "agenda_list",
            description: "Read scheduled reminders and AI tasks for the current conversation. "
                + "Use it to answer questions about existing tasks, their status, or when they will run.",
            schema: z.object({
                status: z.enum([
                    AgendaStatus.Pending, AgendaStatus.Done, AgendaStatus.Cancelled, AgendaStatus.Expired, "all",
                ]).default(AgendaStatus.Pending),
                limit: z.number().int().positive().max(DEFAULT_LIST_LIMIT).default(DEFAULT_LIST_LIMIT),
            }),
            func: async ({ status, limit }: { status: AgendaStatus | "all"; limit: number }) => {
                if (ctx.channelSessionId <= 0) return createErrorResult("No current channel session.");
                const items = await this.service.list({ channelSessionId: ctx.channelSessionId, status, limit: limit + 1 });
                return JSON.stringify({
                    items: items.slice(0, limit).map(({ id, content, status, schedule }) => ({
                        id,
                        content,
                        status,
                        enabled: schedule.enabled,
                        nextFireAt: schedule.enabled && schedule.nextFireAt !== null
                            ? new Date(schedule.nextFireAt).toISOString()
                            : null,
                    })),
                    hasMore: items.length > limit,
                });
            },
        });
        return [createTool, listTool];
    }

    onTurnCompleted(turn: AgentTurn, ctx: AgentPluginContext): void {
        // Tool results carry the call ID. Label Agenda results for the sync transcript.
        const createCallIds = new Set(turn.conversation.flatMap(message =>
            (message.tool_calls ?? []).filter(call => call.name === CREATE_TOOL_NAME).map(call => call.id),
        ));
        const conversation = turn.conversation.map(message =>
            message.role === MessageRole.Tool && message.tool_call_id && createCallIds.has(message.tool_call_id)
                ? { ...message, name: CREATE_TOOL_NAME }
                : message,
        );
        this.service.extractFromConversation(conversation, ctx.channelSessionId);
    }
}
