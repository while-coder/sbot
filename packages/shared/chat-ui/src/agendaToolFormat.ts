import { tpl } from './labels'
import type { ChatLabels, ChatMessage } from './types'

type Labels = Required<ChatLabels>
type AgendaStatus = keyof Labels['toolAgendaStatuses']
type AgendaAction = keyof Labels['toolAgendaActions']

export type AgendaToolDetail =
  | {
    kind: 'agenda-create'
    task: string
    result?: string
    schedule?: string
    window?: string
    first?: string
    next?: string
    action: string
    limit?: string
    message?: string
    messageLabel: string
  }
  | {
    kind: 'agenda-list'
    items: { id: number; task: string; status: string; next?: string }[]
    hasMore: boolean
  }

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value
}

function resultText(result?: ChatMessage): string | undefined {
  if (result?.status === 'error' || result?.status === 'running') return
  const content = result?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content) && content.every(part => typeof part === 'string' || (part?.type === 'text' && typeof part.text === 'string'))) {
    return content.map(part => typeof part === 'string' ? part : part.text).join('')
  }
}

function formatTime(iso: unknown): string | undefined {
  if (typeof iso !== 'string') return
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return
  return new Date(timestamp).toLocaleString(undefined, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

function scheduleText(schedule: Record<string, unknown> | undefined, labels: Labels): string | undefined {
  if (schedule?.kind === 'absolute') return formatTime(schedule.at)
  if (schedule?.kind !== 'interval') return
  const every = record(schedule.every)
  const unit = every?.unit
  const amount = every?.amount
  if (typeof unit === 'string' && Object.prototype.hasOwnProperty.call(labels.toolAgendaUnits, unit) && typeof amount === 'number' && amount > 0) {
    return tpl(labels.toolAgendaInterval, { amount, unit: labels.toolAgendaUnits[unit as keyof Labels['toolAgendaUnits']] })
  }
}

function windowText(value: unknown, labels: Labels, resolvedTimeZone?: string): string | undefined {
  const window = record(value)
  if (!Array.isArray(window?.weekdays) || !Array.isArray(window.ranges)) return
  const days = window.weekdays.flatMap(day => Number.isInteger(day) && labels.toolAgendaWeekdays[day - 1]
    ? [labels.toolAgendaWeekdays[day - 1]] : [])
  const ranges = window.ranges.flatMap(range => text(range?.start) && text(range?.end) ? [`${range.start}–${range.end}`] : [])
  if (days.length && ranges.length) {
    return [days.join('、'), ranges.join(' / '), resolvedTimeZone ?? text(window.timeZone)].filter(Boolean).join(' · ')
  }
}

function creationReceipt(result?: ChatMessage) {
  const raw = resultText(result)
  const header = raw?.match(/^(Created|Already scheduled) agenda #(\d+):/)
  if (!raw || !header || typeof DOMParser === 'undefined') return
  const xmlStart = raw.lastIndexOf('\n\n<agenda ')
  if (xmlStart < 0) return
  const agenda = new DOMParser().parseFromString(raw.slice(xmlStart + 2), 'application/xml').documentElement
  if (agenda.tagName !== 'agenda' || agenda.getAttribute('id') !== header[2]) return
  const schedule = agenda.querySelector('schedule')
  if (!schedule) return
  const next = schedule.getAttribute('nextFireAt')
  let timeZone: string | undefined
  const window = schedule.getAttribute('window')
  if (window) {
    try { timeZone = text(record(JSON.parse(window))?.timeZone) } catch { /* Keep the requested time zone. */ }
  }
  return {
    id: header[2],
    existed: header[1] === 'Already scheduled',
    next: formatTime(next ? `${next}Z` : null),
    action: schedule.getAttribute('action'),
    limit: schedule.getAttribute('maxFires') ?? '∞',
    timeZone,
  }
}

export function presentAgendaCreate(args: unknown, labels: Labels, result?: ChatMessage) {
  const input = record(args)
  const task = text(input?.content)
  if (!task) return
  const schedule = record(input?.schedule)
  const timing = scheduleText(schedule, labels)
  const receipt = creationReceipt(result)
  const requestedAction = receipt?.action ?? schedule?.action
  const action: AgendaAction = requestedAction === 'invoke' || requestedAction === 'notify_and_record' ? requestedAction : 'notify'
  const count = schedule?.kind === 'absolute' ? 1 : schedule?.count
  const detail: AgendaToolDetail = {
    kind: 'agenda-create',
    task,
    result: receipt ? tpl(receipt.existed ? labels.toolAgendaExists : labels.toolAgendaCreated, { id: receipt.id }) : undefined,
    schedule: timing,
    window: windowText(schedule?.window, labels, receipt?.timeZone),
    first: receipt ? undefined : formatTime(schedule?.startAt),
    next: receipt?.next === timing ? undefined : receipt?.next,
    action: labels.toolAgendaActions[action],
    limit: receipt?.limit ?? (schedule ? (typeof count === 'number' && count > 0 ? String(count) : '∞') : undefined),
    message: text(schedule?.message),
    messageLabel: action === 'invoke' ? labels.toolAgendaInstructions : labels.toolAgendaActions.notify,
  }
  return {
    title: labels.toolAgendaCreate,
    summary: [task, timing, receipt?.existed ? detail.result : undefined].filter(Boolean).join(' · '),
    detail,
    resultInDetail: !!receipt,
  }
}

export function presentAgendaList(labels: Labels, result?: ChatMessage) {
  const title = labels.toolAgendaList
  const raw = resultText(result)
  if (!raw) return { title, summary: '' }

  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return { title, summary: '' } }
  const data = record(parsed)
  if (!Array.isArray(data?.items) || typeof data.hasMore !== 'boolean') return { title, summary: '' }

  const items: Extract<AgendaToolDetail, { kind: 'agenda-list' }>['items'] = []
  for (const value of data.items) {
    const item = record(value)
    const task = text(item?.content)
    if (!item || !task || !Number.isSafeInteger(item.id) || typeof item.id !== 'number'
      || typeof item.status !== 'string' || !Object.prototype.hasOwnProperty.call(labels.toolAgendaStatuses, item.status)
      || typeof item.enabled !== 'boolean') return { title, summary: '' }
    const status = item.status === 'pending' && !item.enabled ? 'paused' : item.status as AgendaStatus
    items.push({ id: item.id, task, status: labels.toolAgendaStatuses[status], next: formatTime(item.nextFireAt) })
  }
  const detail: AgendaToolDetail = { kind: 'agenda-list', items, hasMore: data.hasMore }
  return {
    title,
    summary: items.length ? tpl(labels.toolAgendaListed, { count: items.length }) : labels.toolAgendaEmpty,
    detail,
    resultInDetail: true,
  }
}
