"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.agendaTriggerEnginePool = exports.agendaStorePool = void 0;
const path_1 = __importDefault(require("path"));
const agent_agenda_1 = require("agent.agenda");
const Config_1 = require("../Core/Config");
const LoggerService_1 = require("../Core/LoggerService");
const Delivery_1 = require("./Delivery");
exports.agendaStorePool = new agent_agenda_1.AgendaStorePool(agendaId => path_1.default.join(Config_1.config.getAgendaPath(agendaId), "scheduled.db"), () => Object.keys(Config_1.config.settings.agendaProfiles ?? {}));
exports.agendaTriggerEnginePool = new agent_agenda_1.AgendaTriggerEnginePool(exports.agendaStorePool, Delivery_1.deliverAgenda, LoggerService_1.LoggerService.getLogger("Agenda/TriggerEngine.ts"), agendaId => Config_1.config.getAgendaProfile(agendaId)?.name ?? agendaId);
