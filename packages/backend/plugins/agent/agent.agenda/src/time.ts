import { TimeUtils } from "scorpio.ai";
import { DateTime, IANAZone } from "luxon";
import {
    AgendaTimeUnit, AgendaTriggerKind, type AgendaRelativeTime, type AgendaSchedule,
    type AgendaScheduleWindow, type AgendaScheduleWindowInput,
} from "./types";

/** Agenda 默认触发宽限窗口：错过该时长的 absolute 触发被视为 missed。 */
export const DEFAULT_GRACE_MS = 24 * 60 * 60 * 1000;

export function relativeToMs(value: AgendaRelativeTime): number {
    const amount = Math.max(1, Math.floor(value.amount));
    switch (value.unit) {
        case AgendaTimeUnit.Minute: return amount * 60 * 1000;
        case AgendaTimeUnit.Hour:   return amount * 60 * 60 * 1000;
        case AgendaTimeUnit.Day:    return amount * 24 * 60 * 60 * 1000;
        case AgendaTimeUnit.Week:   return amount * 7 * 24 * 60 * 60 * 1000;
        default: throw new Error(`Unsupported time unit: ${(value as any).unit}`);
    }
}

export function normalizeScheduleWindow(input: AgendaScheduleWindowInput, interval: number): AgendaScheduleWindow {
    if (!Number.isSafeInteger(interval) || interval < TimeUtils.MINUTE_MS || interval > 24 * TimeUtils.HOUR_MS) {
        throw new Error("Weekly time windows require an interval between one minute and 24 hours");
    }
    const timeZone = new Intl.DateTimeFormat(undefined, { timeZone: input.timeZone }).resolvedOptions().timeZone;
    if (!IANAZone.isValidZone(timeZone)) throw new Error("Time windows require an IANA time zone");
    const weekdays = [...new Set(input.weekdays)].sort((a, b) => a - b);
    const ranges = [...input.ranges].sort((a, b) => a.start.localeCompare(b.start));
    for (const [index, range] of ranges.entries()) {
        if (range.start > range.end || (index > 0 && ranges[index - 1].end >= range.start)) {
            throw new Error("Time windows must be within the same day and must not overlap");
        }
    }
    return { weekdays, ranges, timeZone };
}

function clockMinutes(value: string): number {
    return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

export function nextInScheduleWindow(window: AgendaScheduleWindow, interval: number, after: number): number | null {
    const local = DateTime.fromMillis(after, { zone: window.timeZone });
    const step = interval / TimeUtils.MINUTE_MS;
    if (!local.isValid || !Number.isSafeInteger(step) || step <= 0) return null;

    // Allow for a selected weekday whose only window falls in a DST gap.
    for (let offset = 0; offset <= 14; offset++) {
        const day = local.plus({ days: offset }).startOf("day");
        if (!window.weekdays.includes(day.weekday)) continue;
        const floor = offset === 0 ? local.hour * 60 + local.minute : 0;
        for (const range of window.ranges) {
            const start = clockMinutes(range.start);
            const end = clockMinutes(range.end);
            const first = start + Math.max(0, Math.ceil((floor - start) / step)) * step;
            for (let minute = first; minute <= end; minute += step) {
                const candidate = day.set({ hour: Math.floor(minute / 60), minute: minute % 60, second: 0, millisecond: 0 });
                if (candidate.hour * 60 + candidate.minute !== minute) continue;
                // A repeated wall-clock time is a single occurrence, at the earlier offset.
                const timestamp = Math.min(...candidate.getPossibleOffsets().map(value => value.toMillis()));
                if (timestamp > after) return timestamp;
            }
        }
    }
    return null;
}

export function computeInitialNextFire(kind: AgendaTriggerKind, expr: string, now = Date.now()): number | null {
    if (kind === AgendaTriggerKind.Absolute) {
        return TimeUtils.parseAt(expr);
    }
    if (kind === AgendaTriggerKind.Interval) {
        const interval = parseInt(expr, 10);
        if (!Number.isFinite(interval) || interval <= 0) throw new Error(`Invalid interval milliseconds: ${expr}`);
        return now + interval;
    }
    return null;
}

export function computeNextAfterFire(trigger: AgendaSchedule, now = Date.now()): number | null {
    if (trigger.kind === AgendaTriggerKind.Interval) {
        const interval = parseInt(trigger.expr, 10);
        if (!Number.isFinite(interval) || interval <= 0) return null;
        if (trigger.window) return nextInScheduleWindow(trigger.window, interval, now);
        return now + interval;
    }
    return null;
}
