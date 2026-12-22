import { ChatToolCall, ToolApproval } from "scorpio.ai";
import { SessionService } from "channel.base";
import { config } from "../Core/Config";

export function buildExecuteTool(
    session: SessionService | undefined,
    agentId: string,
    sessionAutoApproveAll: boolean,
    executeApproval: (toolCall: ChatToolCall, signal?: AbortSignal) => Promise<ToolApproval>,
): (toolCall: ChatToolCall, signal?: AbortSignal) => Promise<ToolApproval> {
    const approveTools = session ? (session.settings.approveTools ??= {}) : undefined;
    const agentEntry = config.getAgent(agentId);
    const agentAutoApprove = agentEntry?.autoApproveTools;
    const agentAutoApproveAll = agentEntry?.autoApproveAllTools;

    return async (toolCall: ChatToolCall, signal?: AbortSignal) => {
        if (config.settings.autoApproveAllTools) return ToolApproval.Allow;
        if (config.settings.autoApproveTools?.includes(toolCall.name)) return ToolApproval.Allow;
        if (sessionAutoApproveAll) return ToolApproval.Allow;
        if (agentAutoApproveAll) return ToolApproval.Allow;
        if (agentAutoApprove?.includes(toolCall.name)) return ToolApproval.Allow;
        const approvedArgs = approveTools?.[toolCall.name];
        if (approvedArgs && (approvedArgs.includes('*') || approvedArgs.includes(JSON.stringify(toolCall.args)))) {
            return ToolApproval.Allow;
        }
        const result = await executeApproval(toolCall, signal);
        if (!session || !approveTools) return result;
        if (result === ToolApproval.AlwaysTool) {
            approveTools[toolCall.name] = ['*'];
            session.saveSettings();
        } else if (result === ToolApproval.AlwaysArgs) {
            const existing = approveTools[toolCall.name] ?? [];
            existing.push(JSON.stringify(toolCall.args));
            approveTools[toolCall.name] = existing;
            session.saveSettings();
        }
        return result;
    };
}
