import type { ChatMessage } from "scorpio.ai";
import type { AgendaCreateArgs, AgendaItem, AgendaUpdatePatch } from "../types";

export enum AgendaActionType {
    Create = 'create',
    Edit = 'edit',
}

export type AgendaAction =
    | { type: AgendaActionType.Create; args: AgendaCreateArgs }
    | { type: AgendaActionType.Edit; id: number; patch: AgendaUpdatePatch };

export interface IAgendaExtractor {
    extract(messages: ChatMessage[], existingItems: AgendaItem[]): Promise<AgendaAction[]>;
    modelLabel(): string;
}

export const IAgendaExtractor = Symbol("IAgendaExtractor");
