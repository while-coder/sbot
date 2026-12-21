import { AskQuestionType, MessageRole } from './types'
import type { ChatLabels, ChatMessage, ToolCall, StoredMessage } from './types'
import { tpl } from './labels'
import { taskPlanSteps, type TaskPlanStep } from './taskPlan'
import { presentAgendaCreate, presentAgendaList, type AgendaToolDetail } from './agendaToolFormat'

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s
}

function stringify(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v)
}

/** 一行摘要里最多放几个参数。 */
const INLINE_ARGS_MAX = 2

/**
 * 只有标量适合塞进一行摘要：布尔几乎不含区分度（`useRegex=true` 说明不了任何事），
 * 对象和数组要展开才有意义。
 */
function isSummarizable(v: unknown): boolean {
  return (typeof v === 'string' && v !== '') || typeof v === 'number'
}

/**
 * Render the args of a tool call as a compact inline summary.
 *
 * 参数多的工具同样需要摘要 —— 一屏 7 个 `grep` 如果都不显示参数就完全无法区分，
 * 所以这里从中挑出有区分度的几个，而不是放弃。
 */
export function inlineArgs(tc: ToolCall): string {
  const args = tc.args
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  const obj = args as Record<string, unknown>
  const keys = Object.keys(obj)
  if (keys.length === 0) return ''
  // 保持参数原有顺序：工具定义通常把主要参数排在前面（grep 的 path/pattern 就在
  // maxMatches/timeoutSec 之前），比按类型重排更可预测。
  const picked = keys.filter((k) => isSummarizable(obj[k]))
  // 全是布尔/对象时回退到原始顺序：低信息量的摘要仍然好过没有摘要。
  const use = (picked.length ? picked : keys).slice(0, INLINE_ARGS_MAX)
  return use.map((k) => `${k}=${truncate(stringify(obj[k]), 40)}`).join('  ')
}

interface ChangedFile {
  path: string
  kind: string
}

interface AskToolQuestion {
  label: string
  options?: string[]
  answer?: string[]
}

export type BuiltInToolDetail =
  | { kind: 'command'; command: string; cwd?: string }
  | { kind: 'command-process'; process: string; wait?: string }
  | { kind: 'plan'; steps: TaskPlanStep[] }
  | { kind: 'files'; changes: ChangedFile[] }
  | { kind: 'agent'; agentId: string; task: string }
  | { kind: 'ask'; title?: string; questions: AskToolQuestion[]; answered: boolean }
  | AgendaToolDetail

interface ToolPresentation {
  title: string
  summary: string
  detail?: BuiltInToolDetail
  resultInDetail?: boolean
  statusText?: string
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function commandProcessStatus(result: ChatMessage | undefined, labels: Required<ChatLabels>): string | undefined {
  if (!result || result.status === 'running') return
  const content = result.content
  const text = typeof content === 'string' ? content
    : Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : undefined
  if (typeof text !== 'string') return

  // The process manager appends its final status after stdout and stderr.
  const note = text.trimEnd().split(/\r?\n\r?\n/).pop() ?? ''
  const exitCode = /^Process exited with code (-?\d+)$/.exec(note)
  if (exitCode && (exitCode[1] !== '0' || result.status !== 'error')) {
    return tpl(labels.toolProcessExitCode, { code: exitCode[1] })
  }
  const signal = /^Process terminated by signal (SIG[A-Z0-9]+)$/.exec(note)
  if (signal) return tpl(labels.toolProcessExitSignal, { signal: signal[1] })
  if (result.status !== 'error' && /^Process is still running\.\r?\nprocessId: \d+\r?\nCall write_stdin with this processId to read more output\.$/.test(note)) {
    return labels.toolProcessRunning
  }
}

function isChangedFile(value: unknown): value is ChangedFile {
  if (!value || typeof value !== 'object') return false
  const { path, kind } = value as Partial<ChangedFile>
  return nonemptyString(path) && nonemptyString(kind)
}

function readAskAnswers(result?: ChatMessage): Map<string, string[]> {
  const answers = new Map<string, string[]>()
  if (result?.status === 'error' || result?.status === 'running' || typeof result?.content !== 'string') return answers

  let parsed: unknown
  try { parsed = JSON.parse(result.content) } catch { return answers }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return answers

  for (const [label, value] of Object.entries(parsed)) {
    if (nonemptyString(value)) answers.set(label, [value])
    else if (Array.isArray(value) && value.length && value.every(nonemptyString)) answers.set(label, value)
  }
  return answers
}

export function toolCountLabel(name: string) {
  switch (name) {
    case 'exec_command':
    case 'codex_command':
      return 'toolCommandCount'
    case 'web_search_exa':
    case 'codex_web_search':
      return 'toolSearchCount'
    case '_ask':
      return 'toolAskCount'
    case 'agenda_create':
    case 'agenda_list':
      return 'toolAgendaCount'
    default:
      return 'toolCalls'
  }
}

export function presentToolCall(call: ToolCall, labels: Required<ChatLabels>, result?: ChatMessage): ToolPresentation {
  const args = call.args as Record<string, unknown> | null
  switch (call.name) {
    case 'agenda_create':
      return presentAgendaCreate(call.args, labels, result) ?? { title: labels.toolAgendaCreate, summary: inlineArgs(call) }
    case 'agenda_list':
      return presentAgendaList(labels, result)
    case '_ask': {
      const answers = readAskAnswers(result)
      const answered = answers.size > 0
      const questions: AskToolQuestion[] = []
      if (Array.isArray(args?.questions)) {
        for (const question of args.questions) {
          if (!nonemptyString(question?.label)) continue
          const label = question.label.trim()
          const choices = question.type === AskQuestionType.Radio || question.type === AskQuestionType.Checkbox
          const options = choices && Array.isArray(question.options) ? question.options.filter(nonemptyString) : undefined
          questions.push({ label, options, answer: answers.get(label) })
          answers.delete(label)
        }
      }
      // A clarification can replace the form while the result still references the original tool call.
      for (const [label, answer] of answers) questions.push({ label, answer })
      const title = nonemptyString(args?.title) ? args.title.trim() : undefined
      return {
        title: labels.toolAsk,
        summary: title ?? questions[0]?.label ?? '',
        detail: questions.length ? { kind: 'ask', title, questions, answered } : undefined,
      }
    }
    case 'web_search_exa':
    case 'codex_web_search':
      return { title: labels.toolWebSearch, summary: nonemptyString(args?.query) ? args.query : inlineArgs(call) }
    case 'exec_command':
    case 'codex_command': {
      const command = call.name === 'exec_command' ? args?.cmd : args?.command
      const cwd = call.name === 'exec_command' ? args?.workdir : args?.cwd
      if (!nonemptyString(command)) break
      return {
        title: labels.toolCommand,
        summary: command.trim().split(/\r?\n/, 1)[0],
        detail: { kind: 'command', command, cwd: nonemptyString(cwd) ? cwd : undefined },
      }
    }
    case 'write_stdin': {
      const terminate = args?.terminate === true
      const title = terminate ? labels.toolTerminateProcess : labels.toolReadProcessOutput
      if (typeof args?.processId !== 'number') return { title, summary: inlineArgs(call) }
      const process = tpl(labels.toolProcessId, { id: args.processId })
      const wait = !terminate && typeof args.yieldMs === 'number'
        ? tpl(labels.toolProcessWait, { ms: args.yieldMs }) : undefined
      return {
        title,
        summary: process,
        detail: { kind: 'command-process', process, wait },
        statusText: terminate ? undefined : commandProcessStatus(result, labels),
      }
    }
    case 'update_plan': {
      const steps = taskPlanSteps(args?.plan)
      if (!steps) break
      const completed = steps.filter(step => step.status === 'completed').length
      const active = steps.find(step => step.status === 'in_progress')
      const progress = tpl(labels.toolPlanProgress, { completed, total: steps.length })
      return {
        title: labels.toolPlanUpdate,
        summary: active ? progress + ' · ' + active.step : progress,
        detail: { kind: 'plan', steps },
      }
    }
    case 'codex_file_change': {
      const changes = args?.changes
      if (!Array.isArray(changes) || !changes.length || !changes.every(isChangedFile)) break
      return {
        title: labels.toolFileChange,
        summary: tpl(labels.toolChangedFiles, { count: changes.length }) + ' · ' + changes[0].path,
        detail: { kind: 'files', changes },
      }
    }
    case 'spawn_agent': {
      const agentId = args?.agentId
      const task = args?.task
      if (!nonemptyString(agentId) || !nonemptyString(task)) break
      return {
        title: labels.toolAgentDispatch,
        summary: agentId + ' · ' + task,
        detail: { kind: 'agent', agentId, task },
      }
    }
  }
  return { title: call.name, summary: inlineArgs(call) }
}

/** Produce a short single-line preview for a tool-result message. */
export function resultPreviewFromMessage(msg: StoredMessage | undefined): string {
  const raw = msg?.message.content
  if (!raw) return ''

  if (typeof raw === 'string') {
    return truncate(raw.replace(/\s+/g, ' ').trim(), 80)
  }
  if (!Array.isArray(raw)) return ''

  const textParts: string[] = []
  const mediaTags: string[] = []
  for (const b of raw) {
    if (typeof b === 'string') {
      textParts.push(b)
      continue
    }
    switch (b?.type) {
      case 'text': if (b.text) textParts.push(b.text); break
      case 'image':
      case 'image_url':
      case 'inlineData': mediaTags.push('[image]'); break
      case 'audio':      mediaTags.push('[audio]'); break
      case 'document':   mediaTags.push('[document]'); break
    }
  }
  const text  = textParts.join('').replace(/\s+/g, ' ').trim()
  const media = mediaTags.join(' ')
  const combined = [media, text].filter(Boolean).join(' ')
  return combined ? truncate(combined, 80) : ''
}

/** Find the tool-result message for `toolCallId` and produce a short single-line preview. */
export function resultPreview(messages: StoredMessage[], toolCallId: string): string {
  const msg = messages.find(
    (m) => m.message.role === MessageRole.Tool && m.message.tool_call_id === toolCallId,
  )
  return resultPreviewFromMessage(msg)
}
