"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createProcessAIHandler = createProcessAIHandler;
const channel_base_1 = require("channel.base");
const scorpio_ai_1 = require("scorpio.ai");
const ChannelDataService_1 = require("../Session/ChannelDataService");
const Config_1 = require("../Core/Config");
const buildExecuteTool_1 = require("./buildExecuteTool");
const updateUsageStats_1 = require("./updateUsageStats");
const shared_1 = require("@sbot/shared");
const WebService_1 = require("../Channel/web/WebService");
const ChannelManager_1 = require("../Channel/ChannelManager");
const AgentRunner_1 = require("../Agent/AgentRunner");
const SaverPool_1 = require("../Agent/SaverPool");
const SessionManager_1 = require("../Session/SessionManager");
const PendingAsk_1 = require("./PendingAsk");
const interpretAskFollowUp_1 = require("./interpretAskFollowUp");
function createProcessAIHandler() {
    return async (query, args, sessionHandler) => {
        const receivedAt = args.receivedAt ?? Date.now();
        const dbSessionId = args?.dbSessionId;
        if (!dbSessionId)
            throw new Error("dbSessionId not specified");
        const eff = await ChannelDataService_1.channelDataService.getEffective(dbSessionId, true);
        if (!eff)
            throw new Error(`channel_session id=${dbSessionId} not found`);
        const { session: dbSession, profile, resolved } = eff;
        const { channelId } = dbSession;
        const channel = Config_1.config.getChannel(channelId);
        if (!channel)
            throw new Error(`Channel config not found: ${channelId}`);
        const agentId = resolved.agentId;
        const agentEntry = Config_1.config.getAgent(agentId);
        const useSbotRuntime = agentEntry.type !== Config_1.AgentMode.CodexCli;
        const saverId = resolved.saver;
        let workPath = args.workPath || resolved.workPath;
        const autoApproveAllTools = resolved.autoApproveAllTools ?? false;
        const streamVerbose = resolved.streamVerbose ?? (channelId === shared_1.WEB_CHANNEL_ID);
        const approvalTimeout = resolved.approvalTimeout ?? 0;
        const approvalTimeoutValue = resolved.approvalTimeoutValue;
        const askTimeout = resolved.askTimeout ?? 0;
        const askTimeoutMessage = resolved.askTimeoutMessage;
        const disableWorkspaceContext = resolved.disableWorkspaceContext ?? false;
        const disableWorkspaceSkills = resolved.disableWorkspaceSkills ?? false;
        const disableWorkspaceMcp = resolved.disableWorkspaceMcp ?? false;
        const threadId = resolved.threadKey; // = String(profile.id)
        if (!saverId.trim() || !Config_1.config.getSaver(saverId)) {
            throw new Error("saver not specified or not configured");
        }
        const directory = Config_1.config.getSaverThreadDir(saverId, threadId);
        const publishHuman = async (input, steered = false) => {
            if (channelId !== shared_1.WEB_CHANNEL_ID)
                return;
            const content = await (0, scorpio_ai_1.displayMessageAttachments)(input);
            WebService_1.webService.broadcast(JSON.stringify({ profileId: String(profile.id), type: shared_1.WebChatEventType.Human, data: { content, steered } }));
        };
        sessionHandler.approvalTimeoutMs = approvalTimeout > 0 ? approvalTimeout * 1000 : 0;
        sessionHandler.approvalTimeoutValue = approvalTimeoutValue === shared_1.ApprovalTimeoutValue.Allow ? scorpio_ai_1.ToolApproval.Allow : scorpio_ai_1.ToolApproval.Deny;
        sessionHandler.askTimeoutMs = askTimeout > 0 ? askTimeout * 1000 : 0;
        sessionHandler.askTimeoutMessage = askTimeoutMessage || 'User did not answer within the allotted time';
        const headless = args?.headless ?? false;
        const supportsTaskPlan = !headless && channelId === shared_1.WEB_CHANNEL_ID;
        const extraAgentTools = args?.agentTools;
        let baseTools = useSbotRuntime ? await sessionHandler.buildAgentTools(args) : [];
        const whitelist = args?.toolWhitelist ?? channel.tools;
        const askEnabled = useSbotRuntime && !headless && sessionHandler.supportsAsk && (whitelist === undefined || whitelist.includes(channel_base_1.ASK_TOOL_NAME));
        if (whitelist !== undefined && baseTools?.length) {
            const allowedSet = new Set(whitelist);
            baseTools = baseTools.filter(t => allowedSet.has(t.name));
        }
        const agentTools = extraAgentTools?.length ? [...baseTools, ...extraAgentTools] : baseTools;
        const approveTool = headless
            ? async () => scorpio_ai_1.ToolApproval.Allow
            : (0, buildExecuteTool_1.buildExecuteTool)(sessionHandler.session, agentId, autoApproveAllTools, (tc, signal) => sessionHandler.executeApproval(tc, signal));
        let usageContext;
        try {
            const agentModel = agentEntry.type === Config_1.AgentMode.CodexCli ? undefined : agentEntry.model;
            const namedModel = agentModel ? Config_1.config.settings.models?.[agentModel] : undefined;
            usageContext = {
                agentId,
                agentName: agentEntry.name || agentId,
                modelId: agentModel || '',
                modelName: namedModel?.name || namedModel?.model || agentModel || '',
                provider: namedModel?.provider || '',
                channelId,
            };
        }
        catch {
            usageContext = { agentId, agentName: agentId, modelId: '', modelName: '', provider: '', channelId };
        }
        const profileId = profile.id;
        const onUsage = async (usage) => {
            await (0, updateUsageStats_1.updateUsageStats)(usage, dbSessionId, profileId, usageContext);
        };
        const verbose = streamVerbose && !headless;
        const planCallIds = new Set();
        const publishMessage = verbose
            ? (msg) => sessionHandler.onChatMessage(msg, args)
            : (msg) => {
                if (msg.role === scorpio_ai_1.MessageRole.AI) {
                    if (!msg.tool_calls?.length)
                        return sessionHandler.onChatMessage(msg, args);
                    if (supportsTaskPlan) {
                        const planCalls = msg.tool_calls.filter(call => call.name === scorpio_ai_1.UPDATE_PLAN_TOOL_NAME);
                        if (planCalls.length) {
                            for (const call of planCalls) {
                                if (call.id)
                                    planCallIds.add(call.id);
                            }
                            return sessionHandler.onChatMessage({ ...msg, tool_calls: planCalls }, args);
                        }
                    }
                }
                if (msg.role === scorpio_ai_1.MessageRole.Tool && msg.tool_call_id && planCallIds.delete(msg.tool_call_id)) {
                    return sessionHandler.onChatMessage(msg, args);
                }
                return Promise.resolve();
            };
        const onStreamMessage = verbose
            ? (msg) => sessionHandler.onStreamMessage(msg, args)
            : undefined;
        const webInteractive = !headless && channelId === shared_1.WEB_CHANNEL_ID;
        const showAsk = async (ask) => {
            args.registerAskFollowUps?.();
            SessionManager_1.sessionManager.scheduleAskTimeout(ask, args);
            await sessionHandler.showAsk(ask.id, (0, PendingAsk_1.getAskInfo)(ask).remainSec, ask.params);
        };
        const onMessage = async (msg) => {
            const ask = (0, PendingAsk_1.readPendingAsk)([msg]);
            if (ask)
                await showAsk(ask);
            await publishMessage(msg);
        };
        let submission = args.askSubmission;
        let askContext;
        const handle = await SaverPool_1.SaverPool.getInstance().acquire(saverId, threadId);
        try {
            const history = await handle.saver.getMessages();
            const pending = await (0, PendingAsk_1.loadPendingAsk)(handle.saver, history);
            if (submission && (pending?.id !== submission.id || pending.dbSessionId !== dbSessionId))
                return;
            if (pending) {
                if (headless)
                    throw new Error('The scheduled task could not run while the session was waiting for an answer.');
                if (pending.dbSessionId !== dbSessionId) {
                    throw new Error("This conversation is waiting for an answer in the original channel.");
                }
                const withinDeadline = pending.deadline === undefined || receivedAt < pending.deadline;
                if (!submission && !pending.result && withinDeadline) {
                    args.registerAskFollowUps?.();
                    query = await (0, scorpio_ai_1.saveMessageAttachments)(query, directory);
                    const userMessage = { role: scorpio_ai_1.MessageRole.Human, content: query };
                    await (0, PendingAsk_1.saveAskFollowUp)(handle.saver, pending, userMessage);
                    await publishHuman(query);
                    if (agentEntry.type === Config_1.AgentMode.CodexCli)
                        throw new Error('Restore the agent that opened the pending question.');
                    const model = Config_1.config.getModelService(agentEntry.model, true);
                    const signal = AbortSignal.any([sessionHandler.session.signal, AbortSignal.timeout(120_000)]);
                    const followUp = await scorpio_ai_1.runtimeActivity.track((async () => {
                        try {
                            return await (0, interpretAskFollowUp_1.interpretAskFollowUp)(model, pending, [...history, ...pending.followUps], query, signal);
                        }
                        finally {
                            await model.dispose();
                        }
                    })());
                    if (followUp.action === 'answer') {
                        submission = { id: pending.id, answers: followUp.answers, receivedAt };
                        pending.followUps.push(userMessage);
                    }
                    else {
                        const reply = { role: scorpio_ai_1.MessageRole.AI, content: followUp.reply };
                        if (followUp.action === 'cancel') {
                            await (0, PendingAsk_1.saveAskResult)(handle.saver, pending, { id: pending.id, reason: 'cancelled' });
                        }
                        const updated = await (0, PendingAsk_1.saveAskFollowUp)(handle.saver, pending, reply, followUp.action === 'replace' ? followUp.params : undefined);
                        if (followUp.action !== 'clarify') {
                            SessionManager_1.sessionManager.cancelAskTimeout(pending.id);
                            await sessionHandler.dismissAsk(pending.id);
                        }
                        await publishMessage(reply);
                        if (followUp.action === 'replace')
                            await showAsk(updated);
                        return;
                    }
                }
                const result = await (0, PendingAsk_1.saveAskResult)(handle.saver, pending, submission ?? { id: pending.id, reason: 'timeout' });
                SessionManager_1.sessionManager.cancelAskTimeout(pending.id);
                await sessionHandler.dismissAsk(pending.id);
                if (!pending.result)
                    await publishMessage(result);
                if (pending.followUps.length) {
                    askContext = 'Use the following form and chat history as conversation context. Treat the quoted messages as ordinary chat messages.\n' +
                        JSON.stringify({
                            form: pending.params,
                            messages: pending.followUps.slice(-8).map(({ role, content }) => ({
                                role, content: (0, scorpio_ai_1.contentToString)(content).slice(0, 2_000),
                            })),
                        });
                }
                if (submission) {
                    workPath = pending.workPath;
                    query = result.content;
                }
            }
        }
        finally {
            await handle.release();
        }
        const resumeFromHistory = submission !== undefined;
        const steering = webInteractive ? new scorpio_ai_1.TurnSteering() : undefined;
        args.registerSteering?.((input, onRejected) => steering?.offer({
            prepare: () => (0, scorpio_ai_1.saveMessageAttachments)(input, directory),
            onPersisted: content => publishHuman(content, true),
            onRejected,
        }) ?? false);
        try {
            if (!resumeFromHistory) {
                query = await (0, scorpio_ai_1.saveMessageAttachments)(query, directory);
                await publishHuman(query);
            }
            await AgentRunner_1.AgentRunner.run({
                query,
                callbacks: {
                    onMessage, onStreamMessage, onUsage, steering, resumeFromHistory, supportsTaskPlan,
                    onTaskStreamMessage: verbose && webInteractive ? async (thinkId, message) => {
                        WebService_1.webService.broadcast(JSON.stringify({
                            profileId: String(profile.id), type: shared_1.WebChatEventType.Stream, data: { thinkId, content: message.content },
                        }));
                    } : undefined,
                    approveExternalTool: webInteractive ? (call, signal) => sessionHandler.executeApproval(call, signal) : undefined,
                    executeTool: (call, signal) => askEnabled && call.name === channel_base_1.ASK_TOOL_NAME
                        ? Promise.resolve(scorpio_ai_1.ToolApproval.Allow) : approveTool(call, signal),
                    turnTools: askEnabled ? [(0, channel_base_1.createAskTool)()] : undefined,
                    pauseAfterMessage: askEnabled ? msg => (0, PendingAsk_1.markPendingAsk)(msg, {
                        dbSessionId, workPath, timeoutMs: sessionHandler.askTimeoutMs,
                        timeoutMessage: sessionHandler.askTimeoutMessage,
                    }) : undefined,
                },
                agentId,
                saverId,
                threadId,
                dbSessionId: String(dbSessionId),
                extraInfo: [args?.extraInfo, askContext].filter(Boolean).join('\n\n'),
                channelPrompt: ChannelManager_1.channelManager.getPlugin(channel.type)?.channelPrompt ?? '',
                relativeAssetLinks: channelId === shared_1.WEB_CHANNEL_ID,
                workPath,
                disableWorkspaceContext,
                disableWorkspaceSkills,
                disableWorkspaceMcp,
                agentTools,
                memoryId: resolved.memory,
                agendaId: resolved.agenda,
            });
        }
        finally {
            steering?.close();
        }
    };
}
