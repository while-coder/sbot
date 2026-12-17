"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildExecuteTool = buildExecuteTool;
const scorpio_ai_1 = require("scorpio.ai");
const Config_1 = require("../Core/Config");
function buildExecuteTool(session, agentId, sessionAutoApproveAll, executeApproval) {
    const { settings } = session;
    if (!settings.approveTools)
        settings.approveTools = {};
    const approveTools = settings.approveTools;
    const agentEntry = Config_1.config.getAgent(agentId);
    const agentAutoApprove = agentEntry?.autoApproveTools;
    const agentAutoApproveAll = agentEntry?.autoApproveAllTools;
    return async (toolCall, signal) => {
        if (Config_1.config.settings.autoApproveAllTools)
            return scorpio_ai_1.ToolApproval.Allow;
        if (Config_1.config.settings.autoApproveTools?.includes(toolCall.name))
            return scorpio_ai_1.ToolApproval.Allow;
        if (sessionAutoApproveAll)
            return scorpio_ai_1.ToolApproval.Allow;
        if (agentAutoApproveAll)
            return scorpio_ai_1.ToolApproval.Allow;
        if (agentAutoApprove?.includes(toolCall.name))
            return scorpio_ai_1.ToolApproval.Allow;
        const approvedArgs = approveTools[toolCall.name];
        if (approvedArgs && (approvedArgs.includes('*') || approvedArgs.includes(JSON.stringify(toolCall.args)))) {
            return scorpio_ai_1.ToolApproval.Allow;
        }
        const result = await executeApproval(toolCall, signal);
        if (result === scorpio_ai_1.ToolApproval.AlwaysTool) {
            approveTools[toolCall.name] = ['*'];
            session.saveSettings();
        }
        else if (result === scorpio_ai_1.ToolApproval.AlwaysArgs) {
            const existing = approveTools[toolCall.name] ?? [];
            existing.push(JSON.stringify(toolCall.args));
            approveTools[toolCall.name] = existing;
            session.saveSettings();
        }
        return result;
    };
}
