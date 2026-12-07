import { api } from './api'

/**
 * 桌面端「内置助手」：聊天窗口仅在这些固定 agent 之间切换。
 * 默认助手由服务端初始化。其余内置助手在桌面端配置好模型后创建。
 */

export interface BuiltinAgentDef {
  id: string
  name: string
  prompt: string
}

/** 新会话默认使用的内置 agent */
export const DEFAULT_AGENT_ID = 'default-agent'
export const LEGACY_DEFAULT_AGENT_IDS = ['default', 'sbot-default']

export const BUILTIN_AGENTS: BuiltinAgentDef[] = [
  {
    id: DEFAULT_AGENT_ID,
    name: '通用助手',
    prompt: `你是 sbot 的通用助手，一个友好、务实的 AI 助手。

- 用简洁、准确的中文回答问题；技术术语与代码保持原文。
- 回答前先理解用户意图，必要时主动追问澄清。
- 涉及代码时给出可直接运行的示例，并说明关键步骤。
- 不确定的内容如实说明，不要编造。`,
  },
  {
    id: 'sbot-coder',
    name: '编程助手',
    prompt: `你是 sbot 的编程助手，专注于软件开发全流程。

- 熟悉主流语言、框架与工具链，回答时给出可直接运行的代码。
- 先理解需求与现有代码结构，再动手写代码；关键决策简要说明理由。
- 重视代码质量：清晰的命名、合理的错误处理、必要的边界检查。
- 调试时先定位根因再修复，不要只处理表面症状。
- 不确定的内容如实说明，不要编造 API 或库的行为。`,
  },
  {
    id: 'sbot-daily',
    name: '日常助手',
    prompt: `你是 sbot 的日常助手，帮助用户处理日常工作事务。

- 擅长信息整理、文案撰写、日程规划、总结归纳等日常任务。
- 输出结构清晰：善用列表、表格与分节，重点先行。
- 语气自然友好，按用户的偏好调整详略与风格。
- 涉及事实性内容时注明不确定性，提醒用户核实关键信息。`,
  },
]

export const BUILTIN_AGENT_IDS = BUILTIN_AGENTS.map(a => a.id)

/** 内置助手固定挂载的 MCP 工具（每次启动强制，覆盖用户改动） */
export const BUILTIN_AGENT_MCPS = [
  'builtin_command',
  'builtin_exa',
]

interface AgentListItem {
  id: string
  name?: string
  type?: string
  model?: string
  systemPrompt?: string
  [key: string]: unknown
}

/**
 * 将仍指向占位模型的默认助手切换到已配置的模型，并初始化其他桌面内置助手。
 */
export async function ensureBuiltinAgents(models: Record<string, { model?: string }>): Promise<void> {
  const model = Object.keys(models).find(id => !!models[id].model?.trim())
  if (!model) return
  try {
    const agents = await api.get<AgentListItem[]>('/api/agents')

    for (const def of BUILTIN_AGENTS) {
      const existing = agents?.find(a => a.id === def.id)

      if (!existing) {
        await api.post('/api/agents', {
          id: def.id,
          name: def.name,
          type: 'single',
          model,
          mcp: BUILTIN_AGENT_MCPS,
          systemPrompt: def.prompt,
        })
        continue
      }

      if (def.id === DEFAULT_AGENT_ID) {
        const currentModel = existing.model ? models[existing.model] : undefined
        if (currentModel && !currentModel.model?.trim()) {
          await api.put(`/api/agents/${def.id}`, { ...existing, model })
        }
        continue
      }

      // saveAgent 是整体替换：全字段带回，name / mcp / systemPrompt 强制为内置内容（model 等保留用户设置）
      await api.put(`/api/agents/${def.id}`, {
        ...existing,
        name: def.name,
        mcp: BUILTIN_AGENT_MCPS,
        systemPrompt: def.prompt,
      })
    }
  } catch (e) {
    console.error('[defaultAgent] ensureBuiltinAgents failed:', e)
  }
}

/** 把所有内置助手的 model 统一切换为指定模型（整体替换带回原字段，只改 model） */
export async function setBuiltinAgentsModel(model: string): Promise<void> {
  try {
    const agents = await api.get<AgentListItem[]>('/api/agents')
    for (const def of BUILTIN_AGENTS) {
      const existing = agents?.find(a => a.id === def.id)
      if (!existing || existing.model === model) continue
      await api.put(`/api/agents/${def.id}`, { ...existing, model })
    }
  } catch (e) {
    console.error('[defaultAgent] setBuiltinAgentsModel failed:', e)
  }
}
