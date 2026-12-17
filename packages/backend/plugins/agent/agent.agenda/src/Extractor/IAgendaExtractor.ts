import type { ChatMessage } from "scorpio.ai";
import type { AgendaCreateArgs, AgendaItem, AgendaUpdatePatch } from "../types";

export enum AgendaActionType {
    Create = 'create',
    Edit = 'edit',
    Delete = 'delete',
    DeleteAllPending = 'delete_all_pending',
}

export type AgendaAction =
    | { type: AgendaActionType.Create; args: AgendaCreateArgs }
    | { type: AgendaActionType.Edit; id: number; patch: AgendaUpdatePatch }
    | { type: AgendaActionType.Delete; id: number }
    | { type: AgendaActionType.DeleteAllPending };

export interface IAgendaExtractor {
    extract(messages: ChatMessage[], existingItems: AgendaItem[]): Promise<AgendaAction[]>;
    modelLabel(): string;
}

export const IAgendaExtractor = Symbol("IAgendaExtractor");
