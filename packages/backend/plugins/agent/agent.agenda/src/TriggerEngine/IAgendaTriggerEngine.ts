export interface IAgendaTriggerEngine {
    reload(itemId: number): Promise<void>;
    cancel(itemId: number): void;
}

export const IAgendaTriggerEngine = Symbol("IAgendaTriggerEngine");
