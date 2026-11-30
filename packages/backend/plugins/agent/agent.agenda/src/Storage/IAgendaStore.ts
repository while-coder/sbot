import type { AgendaItem, AgendaTriggerFire } from "../types";
import type { AgendaSyncQueue } from "./AgendaSyncQueue";

export interface IAgendaStore {
    readonly syncQueue: Pick<AgendaSyncQueue,
        'pushPendingMessages' | 'popPendingJob' | 'deletePendingJob' | 'markPendingJobFailed' | 'listPendingJobs'
    >;
    listItems(): Promise<AgendaItem[]>;
    findItem(itemId: number): Promise<AgendaItem | null>;
    listScheduledItems(): Promise<AgendaItem[]>;
    createItem(item: Omit<AgendaItem, "id">): Promise<AgendaItem>;
    updateItem(itemId: number, fields: Partial<Omit<AgendaItem, "id">>): Promise<AgendaItem | null>;
    insertTriggerFire(fire: Omit<AgendaTriggerFire, "id">): Promise<void>;
    listTriggerFires(itemId: number, limit?: number): Promise<AgendaTriggerFire[]>;
    deleteItem(itemId: number): Promise<AgendaItem | null>;
    deleteAll(): Promise<void>;
    runExclusive<T>(fn: () => Promise<T> | T): Promise<T>;
    dispose(): void;
}

export const IAgendaStore = Symbol("IAgendaStore");
