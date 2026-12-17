import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    AgendaAgentPlugin, AgendaService, AgendaStore, nextInScheduleWindow, type AgendaScheduleWindow,
} from "agent.agenda";
import { AgentMemorySaver } from "scorpio.saver";

const halfHour = 30 * 60_000;
const window: AgendaScheduleWindow = {
    weekdays: [1, 2, 3, 4, 5],
    ranges: [{ start: "10:00", end: "12:00" }, { start: "14:00", end: "19:00" }],
    timeZone: "Asia/Shanghai",
};

test("weekly windows include aligned endpoints and skip breaks and weekends", () => {
    for (const [after, expected] of [
        ["2026-12-18T09:59:59+08:00", "2026-12-18T10:00:00+08:00"],
        ["2026-12-18T11:30:00+08:00", "2026-12-18T12:00:00+08:00"],
        ["2026-12-18T12:00:00+08:00", "2026-12-18T14:00:00+08:00"],
        ["2026-12-18T18:30:00+08:00", "2026-12-18T19:00:00+08:00"],
        ["2026-12-18T19:00:00+08:00", "2026-12-21T10:00:00+08:00"],
    ]) {
        assert.equal(nextInScheduleWindow(window, halfHour, Date.parse(after)), Date.parse(expected));
    }
});

test("weekly windows skip missing DST times and use the first occurrence of repeated times", () => {
    const sunday = { weekdays: [7], timeZone: "America/New_York" };
    const spring = { ...sunday, ranges: [{ start: "02:30", end: "02:30" }] };
    assert.equal(nextInScheduleWindow(spring, halfHour, Date.parse("2026-03-08T00:00:00-05:00")),
        Date.parse("2026-03-15T02:30:00-04:00"));
    const autumn = { ...sunday, ranges: [{ start: "01:30", end: "01:30" }] };
    assert.equal(nextInScheduleWindow(autumn, halfHour, Date.parse("2026-11-01T00:00:00-04:00")),
        Date.parse("2026-11-01T01:30:00-04:00"));
    assert.equal(nextInScheduleWindow(autumn, halfHour, Date.parse("2026-11-01T01:30:00-04:00")),
        Date.parse("2026-11-08T01:30:00-05:00"));
});

test("the create tool stores and deduplicates a weekly interval as one item", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sbot-agenda-window-"));
    const store = new AgendaStore(join(dir, "agenda.db"));
    const saver = new AgentMemorySaver();
    const service = new AgendaService(store, { reload: async () => {}, cancel: () => {} });
    try {
        const tool = new AgendaAgentPlugin(service).getTools({ channelSessionId: 17, query: "", saver })
            .find(tool => tool.name === "agenda_create");
        assert.ok(tool);
        const schedule = {
            kind: "interval", every: { amount: 30, unit: "minute" },
            startAt: "2099-01-05T12:15:00+08:00", window, message: "喝水",
        };
        const input = { content: "工作日喝水提醒", schedule };
        assert.match(await tool.invoke(input), /^Created agenda #/);
        assert.match(await tool.invoke({
            ...input, schedule: { ...schedule, window: { ...window, weekdays: [...window.weekdays].reverse() } },
        }), /^Already scheduled agenda #/);
        const items = await service.list();
        assert.equal(items.length, 1);
        assert.deepEqual(items[0].schedule.window, window);
        assert.equal(items[0].schedule.nextFireAt, Date.parse("2099-01-05T14:00:00+08:00"));
        await assert.rejects(tool.invoke({
            ...input,
            schedule: { ...schedule, window: { ...window, ranges: [{ start: "10:00", end: "17:00" }, window.ranges[1]] } },
        }), /must not overlap/);
        assert.equal((await service.update(items[0].id, { schedule: { window: null } }))?.schedule.window, undefined);
    } finally {
        await saver.dispose();
        store.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});
