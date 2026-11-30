import { AgendaStore } from "../Storage/AgendaStore";
import type { AgendaItem } from "../types";

/** 按 Agenda 模板管理存储，并聚合跨模板的任务列表。 */
export class AgendaStorePool {
    private cache = new Map<string, AgendaStore>();

    constructor(
        private readonly resolveDbPath: (agendaId: string) => string,
        private readonly resolveAgendaIds: () => string[],
    ) {}

    get(agendaId: string): AgendaStore {
        let store = this.cache.get(agendaId);
        if (!store) {
            store = new AgendaStore(this.resolveDbPath(agendaId));
            this.cache.set(agendaId, store);
        }
        return store;
    }

    remove(agendaId: string): void {
        const store = this.cache.get(agendaId);
        if (store) {
            store.dispose();
            this.cache.delete(agendaId);
        }
    }

    listAllAgendaIds(): string[] {
        return this.resolveAgendaIds();
    }

    async listItemsAcross(agendaIds: string[]): Promise<Array<{ agendaId: string; record: AgendaItem }>> {
        const all: Array<{ agendaId: string; record: AgendaItem }> = [];
        for (const id of agendaIds) {
            const records = await this.get(id).listItems();
            for (const record of records) all.push({ agendaId: id, record });
        }
        return all.sort((a, b) => a.agendaId.localeCompare(b.agendaId) || a.record.id - b.record.id);
    }

    disposeAll(): void {
        for (const store of this.cache.values()) store.dispose();
        this.cache.clear();
    }
}
