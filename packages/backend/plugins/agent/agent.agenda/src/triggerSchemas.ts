import { z } from "zod";
import { AgendaTimeUnit, AgendaTriggerAction, AgendaTriggerKind } from "./types";

const relativeTime = z.object({
    amount: z.number().int().positive(),
    unit: z.enum(AgendaTimeUnit),
});
const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const scheduleWindow = z.object({
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7)
        .describe("ISO weekdays, 1=Monday, 7=Sunday."),
    ranges: z.array(z.object({ start: clockTime, end: clockTime })).min(1)
        .describe("Non-overlapping local HH:mm ranges on each selected day. Start and end are included if the interval lands on them."),
    timeZone: z.string().trim().min(1).optional().describe("IANA time zone, such as Asia/Shanghai. Defaults to the server time zone."),
}).describe("Optional weekly time limits for a single interval task. Each range starts a new interval cadence.");
const message = z.string().trim().min(1).describe("Text delivered when the task runs, or instructions for AI execution.");
const delivery = {
    action: z.enum(AgendaTriggerAction).optional(),
    message,
};

export const AgendaScheduleSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal(AgendaTriggerKind.Absolute), at: z.string().min(1), ...delivery }),
    z.object({
        kind: z.literal(AgendaTriggerKind.Interval),
        every: relativeTime,
        startAt: z.string().optional(),
        count: z.number().int().nonnegative().optional(),
        window: scheduleWindow.optional(),
        ...delivery,
    }),
]);

export const AgendaSchedulePatchSchema = z.object({
    kind: z.enum(AgendaTriggerKind).optional(),
    at: z.string().min(1).optional(),
    every: relativeTime.optional(),
    startAt: z.string().optional(),
    window: scheduleWindow.nullable().optional(),
    count: z.number().int().nonnegative().optional(),
    ...delivery,
    message: message.optional(),
});
