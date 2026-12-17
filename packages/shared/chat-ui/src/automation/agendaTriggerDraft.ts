import type { AgendaSchedule, AgendaScheduleWindow, AgendaTriggerAction, AgendaTriggerKind } from './useAgendas'

export type TriggerUnit = 'minute' | 'hour' | 'day' | 'week'

/** 触发器编辑用的草稿模型：把 trigger 的各类 expr 拆成 UI 友好的字段。 */
export interface TriggerDraft {
  kind: AgendaTriggerKind
  // absolute
  at: string
  // interval
  amount: number
  unit: TriggerUnit
  // shared schedule
  startAt: string
  count: string
  window: AgendaScheduleWindow | null
  // shared delivery
  action: AgendaTriggerAction
  message: string
  /** 投递目标频道会话 db id；0 = 自动解析归属会话。 */
  channelSessionId: number
}

const UNIT_MS: Record<TriggerUnit, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
}

function pad2(n: number): string { return String(n).padStart(2, '0') }

export function tsToLocalInput(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function localInputToIso(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const d = new Date(trimmed)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function reverseInterval(ms: number): { amount: number; unit: TriggerUnit } {
  for (const unit of ['week', 'day', 'hour', 'minute'] as TriggerUnit[]) {
    const u = UNIT_MS[unit]
    if (ms >= u && ms % u === 0) return { amount: Math.floor(ms / u), unit }
  }
  // 退化：保留分钟数（向上取整 1）
  return { amount: Math.max(1, Math.round(ms / UNIT_MS.minute)), unit: 'minute' }
}

export function emptyDraft(): TriggerDraft {
  const inOneHour = new Date(Date.now() + 60 * 60 * 1000)
  return {
    kind: 'absolute',
    at: tsToLocalInput(inOneHour.getTime()),
    amount: 1,
    unit: 'day',
    startAt: '',
    count: '',
    window: null,
    action: 'notify',
    message: '',
    channelSessionId: 0,
  }
}

export function triggerToDraft(trigger: AgendaSchedule): TriggerDraft {
  const base: TriggerDraft = {
    kind: trigger.kind,
    at: '',
    amount: 1,
    unit: 'day',
    startAt: '',
    count: trigger.maxFires > 0 ? String(trigger.maxFires) : '',
    window: trigger.window ? {
      ...trigger.window, weekdays: [...trigger.window.weekdays], ranges: trigger.window.ranges.map(range => ({ ...range })),
    } : null,
    action: trigger.action,
    message: trigger.message ?? '',
    channelSessionId: trigger.channelSessionId > 0 ? trigger.channelSessionId : 0,
  }
  if (trigger.kind === 'absolute') {
    base.at = tsToLocalInput(new Date(trigger.expr).getTime())
  } else if (trigger.kind === 'interval') {
    const ms = Number(trigger.expr)
    if (Number.isFinite(ms) && ms > 0) {
      const { amount, unit } = reverseInterval(ms)
      base.amount = amount
      base.unit = unit
    }
  }
  return base
}

export function draftToSpec(d: TriggerDraft): Record<string, unknown> | null {
  const message = d.message.trim()
  if (!message) return null
  const base: Record<string, unknown> = {
    kind: d.kind,
    action: d.action,
    message,
    channelSessionId: d.channelSessionId > 0 ? d.channelSessionId : 0,
  }
  if (d.kind === 'absolute') {
    const iso = localInputToIso(d.at)
    if (!iso) return null
    base.at = iso
    return base
  }
  const startIso = d.startAt ? localInputToIso(d.startAt) : null
  if (d.startAt && !startIso) return null
  if (startIso) base.startAt = startIso
  const count = d.count.trim() ? Number(d.count) : null
  if (count != null) {
    if (!Number.isSafeInteger(count) || count <= 0) return null
    base.count = Math.floor(count)
  }
  const amount = Number(d.amount)
  if (!Number.isSafeInteger(amount) || amount <= 0) return null
  base.every = { amount: Math.floor(amount), unit: d.unit }
  if (d.window) {
    const { weekdays, ranges, timeZone } = d.window
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
    const sorted = [...ranges].sort((a, b) => a.start.localeCompare(b.start))
    if (!weekdays.length || !ranges.length || !timeZone.trim() || amount * UNIT_MS[d.unit] > UNIT_MS.day
      || sorted.some((range, index) => !clock.test(range.start) || !clock.test(range.end)
        || range.start > range.end || (index > 0 && sorted[index - 1].end >= range.start))) return null
    base.window = { weekdays: [...weekdays].sort((a, b) => a - b), ranges: sorted, timeZone: timeZone.trim() }
  }
  return base
}


/** Only send changed fields so updating text or delivery preserves the current cadence. */
export function draftToPatch(original: TriggerDraft, current: TriggerDraft): Record<string, unknown> | null {
  const next = draftToSpec(current)
  if (!next) return null
  const previous = draftToSpec(original)
  if (previous && previous.kind === next.kind) {
    if ('count' in previous && !('count' in next)) next.count = 0
    if ('window' in previous && !('window' in next)) next.window = null
    return Object.fromEntries(Object.entries(next)
      .filter(([key, value]) => JSON.stringify(previous[key]) !== JSON.stringify(value)))
  }
  if (next.kind !== 'absolute' && !('count' in next)) next.count = 0
  return next
}
