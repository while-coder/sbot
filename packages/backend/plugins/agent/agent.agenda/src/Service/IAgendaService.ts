import type { ChatMessage } from "scorpio.ai";
import type { PendingAgendaJobRow } from "../Storage/AgendaSyncQueue";
import type { AgendaCreateArgs, AgendaCreateResult, AgendaItem, AgendaListFilter, AgendaUpdatePatch } from "../types";

export interface IAgendaService {
    readonly syncEnabled: boolean;
    create(args: AgendaCreateArgs): Promise<AgendaCreateResult>;
    list(filter?: AgendaListFilter): Promise<AgendaItem[]>;
    update(id: number, patch: AgendaUpdatePatch): Promise<AgendaItem | null>;
    complete(id: number): Promise<AgendaItem | null>;
    cancel(id: number): Promise<AgendaItem | null>;
    pause(id: number): Promise<AgendaItem | null>;
    resume(id: number): Promise<AgendaItem | null>;
    delete(id: number): Promise<AgendaItem | null>;
    formatForLLM(filter?: AgendaListFilter): Promise<string>;
    formatDetailForLLM(id: number, opts?: { fires?: boolean }): Promise<string>;
    extractFromConversation(messages: ChatMessage[], channelSessionId: number): void;
    processPending(): void;
    listPending(limit?: number): PendingAgendaJobRow[];
    release(): void;
}

export const IAgendaService = Symbol("IAgendaService");
