import { MessageKind, MessageRole, type StoredMessage } from './types'

export const UPDATE_PLAN_TOOL_NAME = 'update_plan'

export interface TaskPlanStep {
  step: string
  status: 'pending' | 'in_progress' | 'completed'
}

function isTaskPlanStep(value: unknown): value is TaskPlanStep {
  if (!value || typeof value !== 'object') return false
  const { step, status } = value as Partial<TaskPlanStep>
  return typeof step === 'string' && step.trim().length > 0
    && (status === 'pending' || status === 'in_progress' || status === 'completed')
}

export function taskPlanSteps(value: unknown): TaskPlanStep[] | undefined {
  if (Array.isArray(value) && value.length && value.every(isTaskPlanStep)) return value
}

export function latestTaskPlan(messages: StoredMessage[]) {
  const results = new Map<string, string>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const { kind, taskId, message } = messages[index]
    if (kind === MessageKind.Archive || taskId) continue

    if (message.role === MessageRole.Tool && message.status === 'success'
      && message.tool_call_id && typeof message.content === 'string') {
      results.set(message.tool_call_id, message.content)
    }

    const calls = message.role === MessageRole.AI ? message.tool_calls ?? [] : []
    for (let callIndex = calls.length - 1; callIndex >= 0; callIndex--) {
      const call = calls[callIndex]
      if (call.name !== UPDATE_PLAN_TOOL_NAME) continue
      const result = results.get(call.id)
      if (!result) continue
      try {
        const { plan } = JSON.parse(result) as { plan?: unknown }
        const steps = taskPlanSteps(plan)
        if (steps) return { callId: call.id, steps }
      } catch {
        // Ignore malformed tool results in the conversation history.
      }
    }
  }
}
