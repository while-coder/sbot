"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.updateUsageStats = updateUsageStats;
const shared_1 = require("@sbot/shared");
const Database_1 = require("../Core/Database");
const ChannelDataService_1 = require("../Session/ChannelDataService");
const WebService_1 = require("../Channel/web/WebService");
async function updateUsageStats(usage, dbSessionId, profileId, context) {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const cacheCreation = usage.cache_creation_input_tokens ?? 0;
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    // usage_logs 同时记录 sessionId（发送方）和 profileId（thread 维度）
    await Database_1.database.create(Database_1.database.usageLogs, {
        date,
        timestamp: now.getTime(),
        agentId: context.agentId,
        agentName: context.agentName,
        modelId: context.modelId,
        modelName: context.modelName,
        provider: context.provider,
        channelId: context.channelId,
        sessionId: dbSessionId,
        profileId,
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        totalTokens: usage.total_tokens,
        cacheCreationTokens: cacheCreation,
        cacheReadTokens: cacheRead,
    });
    // 累计 token 写到 profile（共享 profile 的 session 共享统计）
    const tokenUpdate = {
        inputTokens: Database_1.database.sequelize.literal(`inputTokens + ${usage.input_tokens}`),
        outputTokens: Database_1.database.sequelize.literal(`outputTokens + ${usage.output_tokens}`),
        totalTokens: Database_1.database.sequelize.literal(`totalTokens + ${usage.total_tokens}`),
        lastInputTokens: usage.input_tokens,
        lastOutputTokens: usage.output_tokens,
        lastTotalTokens: usage.total_tokens,
    };
    await Database_1.database.update(Database_1.database.sessionProfile, tokenUpdate, { where: { id: profileId } });
    const row = await ChannelDataService_1.channelDataService.getSession(dbSessionId);
    if (row && row.channelId === shared_1.WEB_CHANNEL_ID) {
        WebService_1.webService.broadcast(JSON.stringify({
            profileId: String(profileId),
            type: shared_1.WebChatEventType.Usage,
            data: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, totalTokens: usage.total_tokens, cacheCreationTokens: cacheCreation, cacheReadTokens: cacheRead },
        }));
    }
}
