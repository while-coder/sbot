import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgendaAgentPlugin, AgendaService, AgendaStatus, AgendaStore, AgendaTriggerKind } from "agent.agenda";
import { AgentMemorySaver } from "scorpio.saver";

test("agenda_list filters by current session and status before applying the limit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sbot-agenda-list-"));
    const store = new AgendaStore(join(dir, "agenda.db"));
    const service = new AgendaService(store, { reload: async () => {}, cancel: () => {} });
    const saver = new AgentMemorySaver();
    const sessionId = 21;
    const baseTime = Date.now() + 60_000;
    const create = async (content: string, channelSessionId: number, delay: number) => {
        const { item } = await service.create({
            content,
            channelSessionId,
            schedule: {
                kind: AgendaTriggerKind.Absolute,
                at: new Date(baseTime + delay).toISOString(),
                message: content,
            },
        });
        return item.id;
    };

    try {
        await create("Other session", 22, 0);
        await create("Unassigned", 0, 1);
        const first = await create("打卡", sessionId, 2);
        await create("Paused", sessionId, 3).then(id => service.pause(id));
        const done = await create("Completed", sessionId, 4);
        await service.complete(done);

        const list = new AgendaAgentPlugin(service)
            .getTools({ channelSessionId: sessionId, query: "", saver })
            .find(tool => tool.name === "agenda_list");
        assert.ok(list);
        assert.deepEqual(JSON.parse(await list.invoke({ limit: 1 })), {
            items: [{
                id: first,
                content: "打卡",
                status: AgendaStatus.Pending,
                enabled: true,
                nextFireAt: new Date(baseTime + 2).toISOString(),
            }],
            hasMore: true,
        });
        const pending = JSON.parse(await list.invoke({}));
        assert.deepEqual(pending.items.map((item: { content: string }) => item.content), ["打卡", "Paused"]);
        assert.equal(pending.items[1].nextFireAt, null);
        assert.equal(pending.hasMore, false);
        const completed = JSON.parse(await list.invoke({ status: AgendaStatus.Done }));
        assert.deepEqual(completed.items.map((item: { id: number }) => item.id), [done]);

        const pausedFirst = await create("Paused before active task", sessionId, 1);
        await service.pause(pausedFirst);
        const active = await service.list({ channelSessionId: sessionId, enabled: true, limit: 1 });
        assert.deepEqual(active.map(item => item.id), [first]);
    } finally {
        await saver.dispose();
        store.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});
