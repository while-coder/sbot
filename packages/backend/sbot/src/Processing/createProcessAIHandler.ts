import { ASK_TOOL_NAME, createAskTool, type ProcessAIHandler } from "channel.base";
import { MessageRole, ToolApproval, TurnSteering, UPDATE_PLAN_TOOL_NAME, type TokenUsage, type ChatMessage, type MessageContent, saveMessageAttachments, displayMessageAttachments } from "scorpio.ai";
import { channelDataService } from "../Session/ChannelDataService";
import { AgentMode, config } from "../Core/Config";
import { buildExecuteTool } from "./buildExecuteTool";
import { updateUsageStats, type UsageContext } from "./updateUsageStats";
import { WebChatEventType, WEB_CHANNEL_ID, ApprovalTimeoutValue } from "@sbot/shared";
import { webService } from "../Channel/web/WebService";
import { channelManager } from "../Channel/ChannelManager";
import { AgentRunner } from "../Agent/AgentRunner";
import { SaverPool } from "../Agent/SaverPool";
import { sessionManager, type ChannelRouteArgs } from "../Session/SessionManager";
import { getAskInfo, markPendingAsk, readPendingAsk, saveAskResult, type PendingAsk } from "./PendingAsk";

export function createProcessAIHandler(): ProcessAIHandler {
    return async (query, args, sessionHandler) => {
        const dbSessionId: number = args?.dbSessionId;
        if (!dbSessionId) throw new Error("dbSessionId not specified");

        const eff = await channelDataService.getEffective(dbSessionId, true);
        if (!eff) throw new Error(`channel_session id=${dbSessionId} not found`);

        const { session: dbSession, profile, resolved } = eff;
        const { channelId } = dbSession;
        const channel = config.getChannel(channelId);
        if (!channel) throw new Error(`Channel config not found: ${channelId}`);

        const agentId = resolved.agentId;
        const agentEntry = config.getAgent(agentId);
        const useSbotRuntime = agentEntry.type !== AgentMode.CodexCli;
        const saverId = resolved.saver;
        let workPath = args.workPath || resolved.workPath;
        const autoApproveAllTools = resolved.autoApproveAllTools ?? false;
        const streamVerbose = resolved.streamVerbose ?? (channelId === WEB_CHANNEL_ID);
        const approvalTimeout = resolved.approvalTimeout ?? 0;
        const approvalTimeoutValue = resolved.approvalTimeoutValue;
        const askTimeout = resolved.askTimeout ?? 0;
        const askTimeoutMessage = resolved.askTimeoutMessage;
        const disableWorkspaceContext = resolved.disableWorkspaceContext ?? false;
        const disableWorkspaceSkills = resolved.disableWorkspaceSkills ?? false;
        const disableWorkspaceMcp = resolved.disableWorkspaceMcp ?? false;
        const threadId = resolved.threadKey;  // = String(profile.id)
        if (!saverId.trim() || !config.getSaver(saverId)) {
            throw new Error("saver not specified or not configured");
        }
        const directory = config.getSaverThreadDir(saverId, threadId);
        const publishHuman = async (input: MessageContent, steered = false) => {
            if (channelId !== WEB_CHANNEL_ID) return;
            const content = await displayMessageAttachments(input);
            webService.broadcast(JSON.stringify({ profileId: String(profile.id), type: WebChatEventType.Human, data: { content, steered } }));
        };

        sessionHandler.approvalTimeoutMs = approvalTimeout > 0 ? approvalTimeout * 1000 : 0;
        sessionHandler.approvalTimeoutValue = approvalTimeoutValue === ApprovalTimeoutValue.Allow ? ToolApproval.Allow : ToolApproval.Deny;
        sessionHandler.askTimeoutMs = askTimeout > 0 ? askTimeout * 1000 : 0;
        sessionHandler.askTimeoutMessage = askTimeoutMessage || 'User did not answer within the allotted time';

        const headless: boolean = args?.headless ?? false;
        const supportsTaskPlan = !headless && channelId === WEB_CHANNEL_ID;
        const extraAgentTools = args?.agentTools;
        let baseTools = useSbotRuntime ? await sessionHandler.buildAgentTools(args) : [];
        const whitelist: string[] | undefined = args?.toolWhitelist ?? channel.tools;
        const askEnabled = useSbotRuntime && !headless && sessionHandler.supportsAsk && (whitelist === undefined || whitelist.includes(ASK_TOOL_NAME));
        if (whitelist !== undefined && baseTools?.length) {
            const allowedSet = new Set(whitelist);
            baseTools = baseTools.filter(t => allowedSet.has(t.name));
        }
        const agentTools = extraAgentTools?.length ? [...baseTools, ...extraAgentTools] : baseTools;

        const approveTool = headless
            ? async () => ToolApproval.Allow
            : buildExecuteTool(sessionHandler.session, agentId, autoApproveAllTools, (tc, signal) => sessionHandler.executeApproval(tc, signal));

        let usageContext: UsageContext;
        try {
            const agentModel = agentEntry.type === AgentMode.CodexCli ? undefined : agentEntry.model;
            const namedModel = agentModel ? config.settings.models?.[agentModel] : undefined;
            usageContext = {
                agentId,
                agentName: agentEntry.name || agentId,
                modelId: agentModel || '',
                modelName: namedModel?.name || namedModel?.model || agentModel || '',
                provider: namedModel?.provider || '',
                channelId,
            };
        } catch {
            usageContext = { agentId, agentName: agentId, modelId: '', modelName: '', provider: '', channelId };
        }

        const profileId = profile.id;
        const onUsage = async (usage: TokenUsage) => {
            await updateUsageStats(usage, dbSessionId, profileId, usageContext);
        };

        const verbose = streamVerbose && !headless;
        const planCallIds = new Set<string>();
        const publishMessage = verbose
            ? (msg: ChatMessage) => sessionHandler.onChatMessage(msg, args)
            : (msg: ChatMessage) => {
                if (msg.role === MessageRole.AI) {
                    if (!msg.tool_calls?.length) return sessionHandler.onChatMessage(msg, args);
                    if (supportsTaskPlan) {
                        const planCalls = msg.tool_calls.filter(call => call.name === UPDATE_PLAN_TOOL_NAME);
                        if (planCalls.length) {
                            for (const call of planCalls) {
                                if (call.id) planCallIds.add(call.id);
                            }
                            return sessionHandler.onChatMessage({ ...msg, tool_calls: planCalls }, args);
                        }
                    }
                }
                if (msg.role === MessageRole.Tool && msg.tool_call_id && planCallIds.delete(msg.tool_call_id)) {
                    return sessionHandler.onChatMessage(msg, args);
                }
                return Promise.resolve();
            };

        const onStreamMessage = verbose
            ? (msg: ChatMessage) => sessionHandler.onStreamMessage(msg, args)
            : undefined;
        const webInteractive = !headless && channelId === WEB_CHANNEL_ID;

        const showAsk = async (ask: PendingAsk) => {
            sessionManager.scheduleAskTimeout(ask, args as ChannelRouteArgs);
            await sessionHandler.showAsk(ask.id, getAskInfo(ask).remainSec, ask.params);
        };
        const onMessage = async (msg: ChatMessage) => {
            const ask = readPendingAsk([msg]);
            if (ask) await showAsk(ask);
            await publishMessage(msg);
        };

        const submission = (args as ChannelRouteArgs).askSubmission;
        const handle = await SaverPool.getInstance().acquire(saverId, threadId);
        try {
            const pending = readPendingAsk(await handle.saver.getMessages());
            if (submission && (pending?.id !== submission.id || pending.dbSessionId !== dbSessionId)) return;
            if (pending) {
                if (headless) throw new Error('The scheduled task could not run while the session was waiting for an answer.');
                if (pending.dbSessionId !== dbSessionId) {
                    throw new Error("This conversation is waiting for an answer in the original channel.");
                }
                const reason = pending.deadline && Date.now() >= pending.deadline ? 'timeout' : 'superseded';
                const result = await saveAskResult(handle.saver, pending, submission ?? { id: pending.id, reason });
                sessionManager.cancelAskTimeout(pending.id);
                await sessionHandler.dismissAsk(pending.id);
                if (!pending.result) await publishMessage(result);
                if (submission) {
                    workPath = pending.workPath;
                    query = result.content;
                }
            }
        } finally {
            await handle.release();
        }

        const resumeFromHistory = submission !== undefined;
        const steering = webInteractive ? new TurnSteering() : undefined;
        args.registerSteering?.((input: MessageContent, onRejected: () => void) => steering?.offer({
            prepare: () => saveMessageAttachments(input, directory),
            onPersisted: content => publishHuman(content, true),
            onRejected,
        }) ?? false);

        try {
            if (!resumeFromHistory) {
                query = await saveMessageAttachments(query, directory);
                await publishHuman(query);
            }
            await AgentRunner.run({
                query,
                callbacks: {
                    onMessage, onStreamMessage, onUsage, steering, resumeFromHistory, supportsTaskPlan,
                    onTaskStreamMessage: verbose && webInteractive ? async (thinkId, message) => {
                        webService.broadcast(JSON.stringify({
                            profileId: String(profile.id), type: WebChatEventType.Stream, data: { thinkId, content: message.content },
                        }));
                    } : undefined,
                    approveExternalTool: webInteractive ? (call, signal) => sessionHandler.executeApproval(call, signal) : undefined,
                    executeTool: (call, signal) => askEnabled && call.name === ASK_TOOL_NAME
                        ? Promise.resolve(ToolApproval.Allow) : approveTool(call, signal),
                    turnTools: askEnabled ? [createAskTool()] : undefined,
                    pauseAfterMessage: askEnabled ? msg => markPendingAsk(msg, {
                        dbSessionId, workPath, timeoutMs: sessionHandler.askTimeoutMs,
                        timeoutMessage: sessionHandler.askTimeoutMessage,
                    }) : undefined,
                },
                agentId,
                saverId,
                threadId,
                dbSessionId: String(dbSessionId),
                extraInfo: args?.extraInfo ?? '',
                channelPrompt: channelManager.getPlugin(channel.type)?.channelPrompt ?? '',
                relativeAssetLinks: channelId === WEB_CHANNEL_ID,
                workPath,
                disableWorkspaceContext,
                disableWorkspaceSkills,
                disableWorkspaceMcp,
                agentTools,
                memoryId: resolved.memory,
                agendaId: resolved.agenda,
            });
        } finally {
            steering?.close();
        }
    };
}
