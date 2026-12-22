export interface McpTool {
  name: string
  description?: string
  inputSchema?: {
    properties?: Record<string, unknown>
    required?: string[]
    [key: string]: unknown
  }
}

export interface SkillItem {
  id?: string
  path?: string
  name: string
  description?: string
  content?: string
  source?: string
  dirName?: string
}

export interface McpItem {
  id: string
  name: string
  description?: string
  source?: string
  type?: string
  url?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  headers?: Record<string, string>
  oauth?: boolean
  oauthAuthorized?: boolean
  toolTimeout?: number
}

export interface ToolCall {
  id: string
  name: string
  args: unknown
}

export enum MessageRole {
  Human = 'human',
  AI    = 'ai',
  Tool  = 'tool',
}

export interface ChatMessage {
  role: MessageRole | string
  content?: string
  tool_calls?: ToolCall[]
  tool_call_id?: string
  name?: string
  /** 工具消息的执行状态：success / error / running（running 为 think 进行中的占位，完成后被真结果按 tool_call_id 覆盖） */
  status?: string
}

export interface StoredMessage {
  message: ChatMessage
  createdAt?: number
  thinkId?: string
}
