import type { ChatMessage } from './api'
import { ApprovalTimeoutValue } from './settings'

/** Client → Server WS message types */
export enum WsCommandType {
  Query    = 'query',
  Approval = 'approval',
  Ask      = 'ask',
  Abort    = 'abort',
}

/** Server → Client WS event types */
export enum WebChatEventType {
  Human    = 'human',
  Stream   = 'stream',
  Message  = 'message',
  ToolCall = 'toolCall',
  ApprovalDone = 'approvalDone',
  Ask      = 'ask',
  AskDone  = 'askDone',
  Done     = 'done',
  Error    = 'error',
  Usage    = 'usage',
}

/** Multimodal message content: plain string or array of content parts (text/image_url/etc.) */
export type DisplayContent = string | any[]

export enum AskQuestionType {
  Radio    = 'radio',
  Checkbox = 'checkbox',
  Input    = 'input',
}

export type AskQuestionSpec =
  | { type: AskQuestionType.Radio;    label: string; options: string[] }
  | { type: AskQuestionType.Checkbox; label: string; options: string[] }
  | { type: AskQuestionType.Input;    label: string; placeholder?: string }

export interface HumanData    { content: DisplayContent; steered?: boolean }
export interface StreamData   { content: DisplayContent; thinkId?: string }
export interface MessageData  { message: ChatMessage; thinkId?: string; taskId?: string; createdAt: number; kind?: string }
export interface ToolCallData { approvalId: string; toolCallId?: string; name: string; args: Record<string, any>; remainSec?: number; timeoutValue?: ApprovalTimeoutValue; approvalOnce?: boolean }
export interface ApprovalDoneData { id: string }
export interface AskData      { id: string; title?: string; questions: AskQuestionSpec[]; remainSec?: number }
export interface AskDoneData  { id: string }
export interface ErrorData    { message: string; steeringRejected?: boolean }
export interface UsageData    { inputTokens: number; outputTokens: number; totalTokens: number }

export type WebChatEventDataMap = {
  [WebChatEventType.Human]:    HumanData
  [WebChatEventType.Stream]:   StreamData
  [WebChatEventType.Message]:  MessageData
  [WebChatEventType.ToolCall]: ToolCallData
  [WebChatEventType.ApprovalDone]: ApprovalDoneData
  [WebChatEventType.Ask]:      AskData
  [WebChatEventType.AskDone]:  AskDoneData
  [WebChatEventType.Done]:     Record<string, never>
  [WebChatEventType.Error]:    ErrorData
  [WebChatEventType.Usage]:    UsageData
}

export type WebChatEvent<T extends WebChatEventType = WebChatEventType> = {
  profileId: string
  type: T
  data: WebChatEventDataMap[T]
}
