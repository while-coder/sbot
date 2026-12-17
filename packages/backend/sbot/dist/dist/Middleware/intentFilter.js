"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.intentFilterMiddleware = void 0;
const ChannelDataService_1 = require("../Session/ChannelDataService");
const classifyIntent_1 = require("../Processing/classifyIntent");
const shared_1 = require("@sbot/shared");
const intentFilterMiddleware = async (ctx, next) => {
    if (ctx.args.mentionBot)
        return next();
    if (ctx.args.dbSessionId == null)
        return next();
    const eff = await ChannelDataService_1.channelDataService.getEffective(ctx.args.dbSessionId);
    if (!eff)
        return next();
    const intentFilterMode = eff.resolved.intentFilterMode ?? shared_1.IntentFilterMode.Auto;
    if (intentFilterMode === shared_1.IntentFilterMode.Off)
        return next();
    if (intentFilterMode === shared_1.IntentFilterMode.All) {
        ctx.filtered = true;
        return;
    }
    const intentModel = eff.resolved.intentModel;
    if (!intentModel)
        return next();
    const intentPrompt = eff.resolved.intentPrompt ?? null;
    const intentThreshold = eff.resolved.intentThreshold ?? 0.7;
    if (await (0, classifyIntent_1.classifyIntent)(ctx.query, intentModel, intentPrompt, intentThreshold, ctx.args.dbSessionId)) {
        return next();
    }
    ctx.filtered = true;
};
exports.intentFilterMiddleware = intentFilterMiddleware;
