import type { AgendaDeliveryHandler } from "agent.agenda";
import type { ChannelSessionRow } from "../Core/Database";
import { database } from "../Core/Database";
import { triggerSession } from "../Core/triggerSession";
import { channelDataService } from "../Session/ChannelDataService";

export const deliverAgenda: AgendaDeliveryHandler = async ({ agendaId, item }) => {
    const { action, message, channelSessionId } = item.schedule;
    const target = await resolveAgendaDelivery(agendaId, channelSessionId);
    if (!target) throw new Error("无投递会话");
    return triggerSession({
        targetId: target.id,
        message,
        mode: action,
        tag: `日程任务 #${item.id}`,
    });
};

async function resolveAgendaDelivery(agendaId: string, channelSessionId: number): Promise<ChannelSessionRow | null> {
    if (channelSessionId > 0) {
        const hinted = await channelDataService.getSession(channelSessionId);
        if (hinted && await sessionUsesAgenda(hinted, agendaId)) return hinted;
    }
    for (const candidate of await database.findAll<ChannelSessionRow>(database.channelSession)) {
        if (await sessionUsesAgenda(candidate, agendaId)) return candidate;
    }
    return null;
}

async function sessionUsesAgenda(session: ChannelSessionRow, agendaId: string): Promise<boolean> {
    return (await channelDataService.getEffective(session.id))?.resolved.agenda === agendaId;
}
