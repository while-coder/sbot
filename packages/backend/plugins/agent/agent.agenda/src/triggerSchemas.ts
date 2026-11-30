import { z } from "zod";
import { AgendaTimeUnit, AgendaTriggerAction, AgendaTriggerKind } from "./types";

const relativeTime = z.object({
    amount: z.number().int().positive(),
    unit: z.enum(AgendaTimeUnit),
});
const message = z.string().trim().min(1).describe("Text delivered when the task runs, or instructions for AI execution.");
const delivery = {
    action: z.enum(AgendaTriggerAction).optional(),
    message,
};
const cron = z.string().trim().regex(/^\S+(\s+\S+){5}$/).describe("Six-field cron: second minute hour day month weekday.");

export const AgendaScheduleSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal(AgendaTriggerKind.Absolute), at: z.string().min(1), ...delivery }),
    z.object({
        kind: z.literal(AgendaTriggerKind.Interval),
        every: relativeTime,
        startAt: z.string().optional(),
        count: z.number().int().nonnegative().optional(),
        ...delivery,
    }),
    z.object({
        kind: z.literal(AgendaTriggerKind.Cron),
        expr: cron,
        startAt: z.string().optional(),
        count: z.number().int().nonnegative().optional(),
        ...delivery,
    }),
]);

export const AgendaSchedulePatchSchema = z.object({
    kind: z.enum(AgendaTriggerKind).optional(),
    at: z.string().min(1).optional(),
    every: relativeTime.optional(),
    expr: cron.optional(),
    startAt: z.string().optional(),
    count: z.number().int().nonnegative().optional(),
    ...delivery,
    message: message.optional(),
});
