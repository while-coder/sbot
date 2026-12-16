import {
    createAgentTool,
    MessageRole,
    type AgentPluginContext,
    type AgentTool,
    type AgentTurn,
    type IAgentPlugin,
} from "scorpio.ai";
import { z } from "zod";
import { AgendaRenderMode, formatAgendaXml } from "../format";
import type { IAgendaService } from "../Service/IAgendaService";
import { AgendaScheduleSchema } from "../triggerSchemas";
import { AgendaPriority, AgendaSource } from "../types";

const CREATE_TOOL_NAME = "agenda_create";

const createSchema = z.object({
    content: z.string().trim().min(1).describe("Short task title in the user's language."),
    priority: z.enum(AgendaPriority).optional(),
    schedule: AgendaScheduleSchema.describe(
        "One schedule. For a one-time reminder use absolute with an ISO datetime and explicit timezone offset. "
        + "For recurring tasks use interval or six-field cron (server timezone). "
        + "Set message to the text to deliver at run time. Use action=invoke for scheduled AI work, or omit it for a reminder.",
    ),
});

/** Agent-facing adapter for the Agenda capability. */
export class AgendaAgentPlugin implements IAgentPlugin {
    readonly name = "agenda";
    readonly inheritToSubAgent = false;

    constructor(private readonly service: IAgendaService) {}

    getTools(ctx: AgentPluginContext): AgentTool[] {
        return [createAgentTool({
            name: CREATE_TOOL_NAME,
            description: "Create a scheduled reminder or AI task for the current conversation. "
                + "Use this when the user explicitly requests a reminder or scheduled task and the timing and content are known, "
                + "including after the user submits a clarification form. Ask for any missing details. "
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
        })];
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
