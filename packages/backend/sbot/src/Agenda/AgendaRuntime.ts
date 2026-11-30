import path from "path";
import { AgendaStorePool, AgendaTriggerEnginePool } from "agent.agenda";
import { config } from "../Core/Config";
import { LoggerService } from "../Core/LoggerService";
import { deliverAgenda } from "./Delivery";

export const agendaStorePool = new AgendaStorePool(
    agendaId => path.join(config.getAgendaPath(agendaId), "scheduled.db"),
    () => Object.keys(config.settings.agendaProfiles ?? {}),
);

export const agendaTriggerEnginePool = new AgendaTriggerEnginePool(
    agendaStorePool,
    deliverAgenda,
    LoggerService.getLogger("Agenda/TriggerEngine.ts"),
    agendaId => config.getAgendaProfile(agendaId)?.name ?? agendaId,
);
