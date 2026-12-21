export interface RemoteEntry {
  name: string;
  host: string;
  port: number;
  secure?: boolean;
}

export interface SessionItem {
  id: string
  profileId?: string
  name?: string
  createdAt?: number
  agent: string
  saver: string
  agentOverride?: string | null
  saverOverride?: string | null
  workPath?: string
  autoApproveAllTools?: boolean
  agenda?: string | null
  memory?: string | null
}

export type ChatLayoutMode = 'auto' | 'compact' | 'wide'

export interface AgentOption { id: string; name?: string }
export interface SaverOption { id: string; name: string }
// ── Message types ──

/** Multimodal message content: a plain string or a list of content parts (text/image_url/…). */
export type DisplayContent = string | any[]

export enum MessageRole {
  Human = 'human',
  AI    = 'ai',
  Tool  = 'tool',
}

export interface ToolCall {
  id: string
  name: string
  args: unknown
}

export interface ChatMessage {
  role: MessageRole | string
  content?: DisplayContent
  tool_calls?: ToolCall[]
  tool_call_id?: string
  name?: string
  /** 工具消息的执行状态：`success` / `error` / `running`。`running` 是 think 进行中的占位，完成后被真结果按 `tool_call_id` 覆盖。 */
  status?: string
}

/**
 * 与 scorpio.ai 的 `MessageKind` 保持一致；只列出 UI 关心的取值。
 * - Normal    : 正常历史
 * - Archive   : 已归档（压缩摘要替代后的旧消息）
 * - Exception : 异常记录（不进入 LLM 上下文）
 * - Command   : 指令型回调输出（不进入 LLM 上下文）
 */
export enum MessageKind {
  Normal    = 'normal',
  Archive   = 'archive',
  Exception = 'exception',
  Command   = 'command',
}

export interface StoredMessage {
  id?: number
  message: ChatMessage
  createdAt?: number
  thinkId?: string
  /** 该消息所属的子 agent task（若有）。供 UI 在 ThinkDrawer 切换 task 视图。 */
  taskId?: string
  /** 记录种类。`Archive` 默认在前端隐藏。 */
  kind: MessageKind | string
}

// ── Content parts ──

export enum ContentPartType {
  Text  = 'text',
  Image = 'image',
  Audio = 'audio',
}

export interface DisplayPart {
  type: ContentPartType
  text?: string
  url?: string
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType?: string }
  | { type: 'image_url'; image_url: { url: string }; mimeType?: string }
  | { type: 'audio'; data: string; mimeType?: string };

/** Wire-compatible with scorpio.ai MessageContent. */
export type MessageContent = string | ContentPart[];

// ── Attachment ──

export interface Attachment {
  name: string
  type: string
  dataUrl?: string
  content?: string
}

// ── Labels (i18n without vue-i18n) ──

export interface ChatLabels {
  send?: string
  sendFailed?: string
  newSessionPrompt?: string
  newSessionPlaceholder?: string
  steeringPending?: string
  inputPlaceholder?: string
  stop?: string
  attachment?: string
  addAttachment?: string
  imageAttachment?: string
  removeAttachment?: string
  attachmentReadFailed?: string
  roleUser?: string
  roleAi?: string
  thinking?: string
  think?: string
  toolCalls?: string
  toolCommandCount?: string
  toolSearchCount?: string
  toolAskCount?: string
  toolAsk?: string
  toolAskWaiting?: string
  toolAskAnswered?: string
  toolAskAnswer?: string
  toolFailedCount?: string
  toolWebSearch?: string
  toolResult?: string
  toolArgs?: string
  toolNoArgs?: string
  toolResultChars?: string
  toolEmptyResult?: string
  toolWaiting?: string
  toolPendingApproval?: string
  toolRunning?: string
  toolCompleted?: string
  toolFailed?: string
  toolCommand?: string
  toolReadProcessOutput?: string
  toolTerminateProcess?: string
  toolProcessId?: string
  toolProcessWait?: string
  toolProcessRunning?: string
  toolProcessExitCode?: string
  toolProcessExitSignal?: string
  toolPlanUpdate?: string
  toolPlanProgress?: string
  toolFileChange?: string
  toolChangedFiles?: string
  toolFileAdded?: string
  toolFileUpdated?: string
  toolFileDeleted?: string
  toolAgentDispatch?: string
  toolRawArgs?: string
  toolRawResult?: string
  toolAgendaCount?: string
  toolAgendaCreate?: string
  toolAgendaList?: string
  toolAgendaCreated?: string
  toolAgendaExists?: string
  toolAgendaListed?: string
  toolAgendaEmpty?: string
  toolAgendaMore?: string
  toolAgendaSchedule?: string
  toolAgendaWindow?: string
  toolAgendaWeekdays?: readonly string[]
  toolAgendaNext?: string
  toolAgendaFirst?: string
  toolAgendaAction?: string
  toolAgendaLimit?: string
  toolAgendaInterval?: string
  toolAgendaInstructions?: string
  toolAgendaUnits?: Record<'minute' | 'hour' | 'day' | 'week', string>
  toolAgendaActions?: Record<'notify' | 'notify_and_record' | 'invoke', string>
  toolAgendaStatuses?: Record<'pending' | 'paused' | 'done' | 'cancelled' | 'expired', string>
  taskPlan?: string
  taskPlanPending?: string
  taskPlanInProgress?: string
  taskPlanCompleted?: string
  noHistory?: string
  dateToday?: string
  dateYesterday?: string
  loading?: string
  download?: string
  close?: string
  switchServer?: string
  connected?: string
  disconnected?: string
  connectFailed?: string
  retryConnect?: string
  selectServer?: string
  localServer?: string
  localServerDesc?: string
  addRemoteServer?: string
  namePlaceholder?: string
  save?: string
  cancel?: string
  add?: string
  sessionList?: string
  settings?: string
  selectSession?: string
  noSession?: string
  newSession?: string
  untitledSession?: string
  createSession?: string
  confirmDeleteSession?: string
  sessionDeleted?: string
  emptySession?: string
  createSessionHint?: string
  sessionActions?: string
  renameSession?: string
  deleteSession?: string
  renameSessionHint?: string
  sessionNamePlaceholder?: string
  editSessionNameHint?: string
  sessionSearchPlaceholder?: string
  sessionNoMatch?: string
  sessionRefreshFailed?: string
  agent?: string
  storage?: string
  more?: string
  workpath?: string
  workpathPlaceholder?: string
  memory?: string
  autoApproveAll?: string
  requestApproval?: string
  autoApproved?: string
  useChannelDefault?: string
  view?: string
  usageLast?: string
  usageTotal?: string
  usageCache?: string
  usageCacheCreation?: string
  usageSaved?: string
  refresh?: string
  clearHistory?: string
  confirmClearHistory?: string
  historyCleared?: string
  selectPlaceholder?: string
  create?: string
  executeTool?: string
  allow?: string
  alwaysAllowArgs?: string
  alwaysAllowAll?: string
  deny?: string
  askSubmit?: string
  askOther?: string
  askOtherPlaceholder?: string
  selectDirTitle?: string
  myComputer?: string
  upDir?: string
  newFolder?: string
  newFolderPlaceholder?: string
  selectThis?: string
  noSubdirs?: string
  noSaver?: string
  /** 已归档消息行右上角的小角标文案 */
  archivedTag?: string
  /** StatusBar 的「显示已归档」复选框文案 */
  showArchived?: string
  /** 命令型消息行右上角的小角标文案 */
  commandTag?: string
  /** 异常型消息行右上角的小角标文案 */
  exceptionTag?: string
  /** Explorer 文件树根目录未设置时的占位文案 */
  explorerNoRoot?: string
  /** Explorer 文件树根目录提示 */
  explorerPickRootHint?: string
  /** Explorer 文件树空目录文案 */
  explorerEmptyDir?: string
  /** Explorer 未选中文件时的占位文案 */
  explorerSelectFile?: string
  /** Explorer 二进制文件提示 */
  explorerBinaryFile?: string
  /** Explorer 文件过大提示，模板变量 {size} */
  explorerTooLarge?: string
  /** Explorer 下载完整文件按钮文案 */
  explorerDownload?: string
  /** Explorer 切换显示的按钮/工具提示 */
  explorerToggle?: string
  /** 右侧面板切换显示的按钮/工具提示 */
  rightPanelToggle?: string
  /** 终端视图标题 */
  terminal?: string
  /** 终端 Shell 选择下拉的 title */
  terminalShell?: string
  /** 终端未检测到可用 shell 的占位文案 */
  terminalNoShell?: string
  /** 终端重连按钮 title */
  terminalReconnect?: string
  /** Explorer 文件列表模式 */
  explorerFiles?: string
  /** Explorer Git 状态模式 */
  explorerGit?: string
  /** Explorer Git 当前分支 */
  explorerGitBranch?: string
  /** Explorer Git 无变更提示 */
  explorerGitNoChanges?: string
  /** Explorer Git 未选中文件时的占位文案 */
  explorerGitSelectFile?: string
  /** Explorer Git diff 为空提示 */
  explorerGitNoDiff?: string
  /** Explorer Git 单栏 diff */
  explorerUnifiedDiff?: string
  /** Explorer Git 双栏 diff */
  explorerSplitDiff?: string
  /** Explorer Git 双栏基础版本 */
  explorerBaseVersion?: string
  /** Explorer Git 双栏本地修改 */
  explorerLocalVersion?: string
  /** Explorer Git 是否显示完整文件内容 */
  explorerFullDiff?: string
  /** Explorer Git 复制路径 */
  explorerCopyPath?: string
  /** Explorer Git 复制 Diff */
  explorerCopyDiff?: string
  /** Explorer Git 已复制 */
  explorerCopied?: string
  /** Explorer 编辑按钮 */
  explorerEdit?: string
  /** Explorer 编辑保存按钮 */
  explorerEditSave?: string
  /** Explorer 编辑取消按钮 */
  explorerEditCancel?: string
  /** Explorer 编辑模式下脏标记（未保存）文案 */
  explorerEditDirty?: string
  /** Explorer 编辑模式下放弃修改的确认文案 */
  explorerEditDiscardConfirm?: string
  /** Explorer 编辑模式下文件被外部修改时的重载确认文案 */
  explorerEditStaleConfirm?: string
  /** Explorer 顶部工具栏：新建文件夹按钮 */
  explorerNewFolder?: string
  /** Explorer 行级：新建子文件夹按钮 title */
  explorerNewSubfolder?: string
  /** Explorer 新建文件夹的输入提示文案（用于 prompt() 标题） */
  explorerNewFolderPlaceholder?: string
  /** Explorer 顶部工具栏：上传文件按钮 */
  explorerUpload?: string
  /** Explorer 行级：上传到此目录按钮 title */
  explorerUploadHere?: string
  /** Explorer 上传进度文案，模板变量 {current}/{total}/{name} */
  explorerUploadProgress?: string
  /** Explorer 上传冲突弹窗标题 */
  explorerUploadConflictTitle?: string
  /** Explorer 单个上传冲突提示，模板变量 {name} */
  explorerUploadConflictSingle?: string
  /** Explorer 多个上传冲突提示，模板变量 {count} */
  explorerUploadConflictMultiple?: string
  /** Explorer 上传冲突列表省略提示，模板变量 {count} */
  explorerUploadConflictMore?: string
  /** Explorer 上传冲突：覆盖按钮 */
  explorerUploadOverwrite?: string
  /** Explorer 上传冲突：跳过按钮 */
  explorerUploadSkip?: string
  /** Explorer 上传冲突：取消上传按钮 */
  explorerUploadCancel?: string
  /** Explorer 上传完成摘要，模板变量 {uploaded}/{skipped}/{failed} */
  explorerUploadSummary?: string
  /** Explorer 上传跳过目录冲突提示，模板变量 {names} */
  explorerUploadSkippedDirectories?: string
  /** Explorer 行级：删除按钮 title */
  explorerDelete?: string
  /** Explorer 删除前的二次确认文案，模板变量 {name} */
  explorerConfirmDelete?: string
  /** Explorer 写操作失败时的统一前缀，模板变量 {message} */
  explorerOperationFailed?: string
}


// ── Create session ──
export interface CreateSessionOpts {
  agent?: string
  saver?: string
  name?: string
  workPath?: string
  autoApproveAllTools?: boolean
}

// ── Token usage ──
export interface UsageInfo {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  lastInputTokens: number
  lastOutputTokens: number
  lastTotalTokens: number
  cacheCreationTokens?: number
  cacheReadTokens?: number
}

export interface UsageData {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cacheCreationTokens?: number
  cacheReadTokens?: number
}

// ── Tool approval ──
export enum ApprovalTimeoutValue {
  Allow = 'allow',
  Deny  = 'deny',
}

export interface ToolCallEvent {
  approvalId: string
  toolCallId?: string
  name: string
  args: Record<string, any>
  /** 剩余秒数；缺省/0 表示无超时，不显示倒计时 */
  remainSec?: number
  /** 超时后默认动作；与 remainSec 配套 */
  timeoutValue?: ApprovalTimeoutValue
  approvalOnce?: boolean
}

export enum ToolApproval {
  Allow      = 'allow',
  AlwaysArgs = 'alwaysArgs',
  AlwaysTool = 'alwaysTool',
  Deny       = 'deny',
}

export interface ToolApprovalPayload {
  approvalId: string
  approval: ToolApproval
}

// ── Ask form ──
export enum AskQuestionType {
  Radio    = 'radio',
  Checkbox = 'checkbox',
  Input    = 'input',
}

export interface AskQuestionSpec {
  type: AskQuestionType
  label: string
  options?: string[]
  placeholder?: string
}

export interface AskEvent {
  id: string
  title?: string
  questions: AskQuestionSpec[]
  startedAt?: string
  /** 剩余秒数；缺省/0 表示无超时，不显示倒计时 */
  remainSec?: number
}

export interface AskAnswerPayload {
  askId: string
  answers: Record<string, string | string[]>
}

// ── Directory browser ──
export interface DirListResult {
  path: string                // 当前绝对路径
  parent: string | null       // 父绝对路径（文件系统根时为 null）
  items: string[]             // 子目录的绝对路径
}

export interface DriveEntry {
  label: string
  path: string                // 绝对路径
}

export interface QuickDir {
  label: string
  path: string                // 绝对路径（空字符串表示"我的电脑"虚拟态）
}

// ── Filesystem tree (Explorer) ──
export interface FsTreeItem {
  name: string
  path: string                // 绝对路径
  type: 'dir' | 'file'
  size?: number
}

export interface FsTreeResult {
  path: string
  items: FsTreeItem[]
}

export interface FsReadResult {
  path: string
  size: number
  /** 文件最近修改时间（ms 级），用于编辑保存时的并发冲突检测 */
  mtime?: number
  tooLarge: boolean
  contentType: 'text' | 'image' | 'binary'
  mimeType: string
  content: string
  dataUrl?: string
}

export interface FsWriteResult {
  path: string
  size: number
  mtime: number
}

// ── Git status (Explorer) ──
export interface GitStatusItem {
  path: string
  oldPath?: string
  status: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
}

export interface GitStatusResult {
  root: string
  branch?: string
  items: GitStatusItem[]
}

export interface GitDiffResult {
  root: string
  path: string
  diff: string
}

// ── App settings ──
export interface AppSettings {
  agents: Record<string, { name?: string; type?: string; model?: string }>
  savers: Record<string, { name: string }>
  models?: Record<string, { contextWindow?: number }>
  channels?: Record<string, { agent?: string; saver?: string; agenda?: string | null; memory?: string | null }>
  agendaProfiles?: Record<string, { name?: string }>
  memoryProfiles?: Record<string, { name?: string }>
}

// ── Session status (pending state on reconnect) ──
export interface SessionStatus {
  pendingApproval?: {
    id: string
    tool: { id?: string; name: string; args: Record<string, any>; approvalOnce?: boolean }
    startedAt: string
    remainSec?: number
    timeoutValue?: ApprovalTimeoutValue
  }
  pendingAsk?: AskEvent & { startedAt: string }
}

// ── Chat events (server → client) ──
export enum ChatEventType {
  ConnectionStatus = 'connectionStatus',
  Human = 'human',
  Stream = 'stream',
  Message = 'message',
  ToolCall = 'toolCall',
  ApprovalDone = 'approvalDone',
  Ask = 'ask',
  AskDone = 'askDone',
  Done = 'done',
  Error = 'error',
  Usage = 'usage',
}

export type ChatEvent =
  | { type: ChatEventType.ConnectionStatus; online: boolean }
  | { type: ChatEventType.Human; profileId: string; data: { content: DisplayContent; steered?: boolean } }
  | { type: ChatEventType.Stream; profileId: string; data: { content: DisplayContent; thinkId?: string } }
  | { type: ChatEventType.Message; profileId: string; data: { message: ChatMessage; thinkId?: string; taskId?: string; createdAt: number; kind?: string } }
  | { type: ChatEventType.ToolCall; profileId: string; data: ToolCallEvent }
  | { type: ChatEventType.ApprovalDone; profileId: string; data: { id: string } }
  | { type: ChatEventType.Ask; profileId: string; data: AskEvent }
  | { type: ChatEventType.AskDone; profileId: string; data: { id: string } }
  | { type: ChatEventType.Done; profileId: string; data: Record<string, never> }
  | { type: ChatEventType.Error; profileId: string; data: { message: string; steeringRejected?: boolean } }
  | { type: ChatEventType.Usage; profileId: string; data: UsageData }
