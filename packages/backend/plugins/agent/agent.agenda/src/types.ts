import { SessionDeliveryMode } from "scorpio.ai";

export enum AgendaStatus {
    Pending = 'pending',
    Done = 'done',
    Cancelled = 'cancelled',
    Expired = 'expired',
}

export enum AgendaPriority {
    Low = 'low',
    Normal = 'normal',
    High = 'high',
}

export enum AgendaSource {
    User = 'user',
    Tool = 'tool',
    Sync = 'sync',
    Rule = 'rule',
}

export enum AgendaAssignee {
    User = 'user',
    AI = 'ai',
    Other = 'other',
}

export enum AgendaTriggerKind {
    Absolute = 'absolute',
    Interval = 'interval',
}

export function isAgendaTriggerKind(value: unknown): value is AgendaTriggerKind {
    return value === AgendaTriggerKind.Absolute || value === AgendaTriggerKind.Interval;
}

export { SessionDeliveryMode as AgendaTriggerAction };

export enum AgendaTimeUnit {
    Minute = 'minute',
    Hour = 'hour',
    Day = 'day',
    Week = 'week',
}

export interface AgendaRelativeTime {
    amount: number;
    unit: AgendaTimeUnit;
}

export interface AgendaScheduleWindowInput {
    weekdays: number[];
    ranges: { start: string; end: string }[];
    timeZone?: string;
}

export interface AgendaScheduleWindow extends AgendaScheduleWindowInput {
    timeZone: string;
}

interface ScheduleDelivery {
    action?: SessionDeliveryMode;
    message: string;
    /** 0 lets the delivery handler resolve a session from the Agenda profile. */
    channelSessionId?: number;
}

export type AgendaScheduleSpec = ScheduleDelivery & (
    | { kind: AgendaTriggerKind.Absolute; at: string }
    | { kind: AgendaTriggerKind.Interval; every: AgendaRelativeTime; startAt?: string; count?: number; window?: AgendaScheduleWindowInput }
);

export interface AgendaSchedulePatch extends Partial<ScheduleDelivery> {
    kind?: AgendaTriggerKind;
    at?: string;
    every?: AgendaRelativeTime;
    startAt?: string;
    window?: AgendaScheduleWindowInput | null;
    /** 0 means unlimited for recurring schedules. */
    count?: number;
}

export interface AgendaCreateArgs {
    content: string;
    schedule: AgendaScheduleSpec;
    priority?: AgendaPriority;
    assignee?: AgendaAssignee;
    assigneeName?: string | null;
    dueAt?: string | null;
    source?: AgendaSource;
    channelSessionId?: number;
}

export interface AgendaUpdatePatch {
    content?: string;
    priority?: AgendaPriority;
    assignee?: AgendaAssignee;
    assigneeName?: string | null;
    dueAt?: string | null;
    schedule?: AgendaSchedulePatch;
}

export interface AgendaListFilter {
    channelSessionId?: number;
    status?: AgendaStatus | 'all';
    enabled?: boolean;
    priority?: AgendaPriority;
    assignee?: AgendaAssignee;
    limit?: number;
}

export interface AgendaCreateResult {
    item: AgendaItem;
    created: boolean;
    existed: boolean;
}

export interface AgendaSchedule {
    kind: AgendaTriggerKind;
    /** ISO instant or interval in milliseconds, according to kind. */
    expr: string;
    window?: AgendaScheduleWindow;
    action: SessionDeliveryMode;
    message: string;
    channelSessionId: number;
    enabled: boolean;
    fireCount: number;
    maxFires: number;
    lastFiredAt: number | null;
    nextFireAt: number | null;
}

export interface AgendaItem {
    id: number;
    content: string;
    schedule: AgendaSchedule;
    status: AgendaStatus;
    priority: AgendaPriority;
    assignee: AgendaAssignee;
    assigneeName: string | null;
    dueAt: number | null;
    source: AgendaSource;
    createdAt: number;
    updatedAt: number;
    doneAt: number | null;
}

export interface AgendaTriggerFire {
    id: number;
    itemId: number;
    scheduledAt: number;
    firedAt: number;
    delivered: boolean;
    action: SessionDeliveryMode;
    message: string;
}
