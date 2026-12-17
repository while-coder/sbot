"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deliverAgenda = void 0;
const Database_1 = require("../Core/Database");
const triggerSession_1 = require("../Core/triggerSession");
const ChannelDataService_1 = require("../Session/ChannelDataService");
const deliverAgenda = async ({ agendaId, item }) => {
    const { action, message, channelSessionId } = item.schedule;
    const target = await resolveAgendaDelivery(agendaId, channelSessionId);
    if (!target)
        throw new Error("无投递会话");
    return (0, triggerSession_1.triggerSession)({
        targetId: target.id,
        message,
        mode: action,
        tag: `日程任务 #${item.id}`,
    });
};
exports.deliverAgenda = deliverAgenda;
async function resolveAgendaDelivery(agendaId, channelSessionId) {
    if (channelSessionId > 0) {
        const hinted = await ChannelDataService_1.channelDataService.getSession(channelSessionId);
        if (hinted && await sessionUsesAgenda(hinted, agendaId))
            return hinted;
    }
    for (const candidate of await Database_1.database.findAll(Database_1.database.channelSession)) {
        if (await sessionUsesAgenda(candidate, agendaId))
            return candidate;
    }
    return null;
}
async function sessionUsesAgenda(session, agendaId) {
    return (await ChannelDataService_1.channelDataService.getEffective(session.id))?.resolved.agenda === agendaId;
}
