<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, provide, defineAsyncComponent } from 'vue'
import type {
  ChatLabels, SessionItem, AppSettings, CreateSessionOpts,
  StoredMessage, UsageInfo, UsageData, MessageContent, Attachment,
  ToolCallEvent, ToolApprovalPayload,
  AskEvent, AskAnswerPayload,
  DisplayContent, ChatEvent, ChatLayoutMode,
} from '../types'
import { MessageRole, ChatEventType, MessageKind } from '../types'
import type { IChatTransport, CommandInfo } from '../transport'
import { resolveLabels, tpl } from '../labels'
import { latestTaskPlan } from '../taskPlan'
import { provideCompact, useCompactProvider } from '../composables/useCompact'
import SessionBar from './SessionBar.vue'
import StatusBar from './StatusBar.vue'
import TaskPlanPanel from './TaskPlanPanel.vue'
import ChatArea from './ChatArea.vue'
import PathPickerModal from './PathPickerModal.vue'
import WorkbenchPanel from './WorkbenchPanel.vue'
import AutomationNav from '../automation/AutomationNav.vue'
import type { AutomationPage } from '../automation/types'
import { SButton, SIconButton, SInput, SModal, confirm, toast } from '@qingfeng346/ui-kit'

const AutomationWorkspace = defineAsyncComponent(() => import('../automation/AutomationWorkspace.vue'))

const props = withDefaults(defineProps<{
  transport: IChatTransport
  labels?: ChatLabels
  showAttachments?: boolean
  showAutomation?: boolean
  showWorkbench?: boolean
  showCompactSettings?: boolean
  alwaysCompact?: boolean
  layoutMode?: ChatLayoutMode
  initialSessionId?: string | null
  initialSessionBarWidth?: number
  fixedWorkPath?: string
  workPathLocked?: boolean
  /** 内置 agent 白名单：仅允许在这些 agent 间切换，非法值一律对齐到第一项；不传则保持原有行为 */
  builtinAgentIds?: string[]
  /** 隐藏输入区下方的「存储」选择器（存储由渠道默认值决定，如桌面专用存储） */
  hideSaverSelect?: boolean
}>(), {
  showAttachments: true,
  showWorkbench: true,
  showCompactSettings: true,
  alwaysCompact: false,
  layoutMode: 'auto',
  initialSessionBarWidth: 180,
  fixedWorkPath: '',
  workPathLocked: false,
  builtinAgentIds: () => [],
  hideSaverSelect: false,
})

provide('chatBaseUrl', computed(() => props.transport.baseUrl ?? ''))

const emit = defineEmits<{
  sessionChange: [id: string | null]
}>()

const L = computed(() => resolveLabels(props.labels))

const CHAT_VIEW_STATE_KEY = 'sbot:chatview:state:v1'
const SESSION_REFRESH_INTERVAL_MS = 30_000

// ── Core state ──

const sessions          = ref<SessionItem[]>([])
const activeProfileId   = ref<string | null>(null)
const settings          = ref<AppSettings>({ agents: {}, savers: {} })
const draftConfig       = ref<Omit<CreateSessionOpts, 'name'>>({})
const composerKey       = ref(0)
const startingSession   = ref(false)
const sendError         = ref('')
let draftOpened = false
let disposed = false
let sessionListLoaded = false
let sessionListRevision = 0
let sessionRefreshTimer: number | undefined
let sessionRefresh: Promise<void> | undefined
const refreshingSessions = ref(false)

const messages          = ref<StoredMessage[]>([])
const isStreaming       = ref(false)
const streamingContent  = ref<DisplayContent>('')
const taskStreams = ref<Record<string, DisplayContent>>({})
const pendingSteers     = ref(0)
const showArchived      = ref(false)

const pendingToolCall   = ref<ToolCallEvent | null>(null)
const pendingAsk        = ref<AskEvent | null>(null)
const usage             = ref<UsageInfo | null>(null)
const commands          = ref<CommandInfo[]>([])

/** Monotonic counter to discard stale async loads when switching sessions quickly. */
let loadGeneration = 0
let askRevision = 0

// ── Refs ──

const chatAreaRef   = ref<InstanceType<typeof ChatArea>>()
const pathPickerRef = ref<InstanceType<typeof PathPickerModal>>()
const rootEl        = ref<HTMLElement | null>(null)
const contentEl     = ref<HTMLElement | null>(null)
const isCompact     = useCompactProvider(rootEl)
const sidebarOpen   = ref(false)
const automationPage = ref<AutomationPage | null>(null)
const settingsOpen  = ref(false)
const compactMenuOpen = ref(false)
const rightPanelOpen  = ref(loadRightPanelOpenState())
const taskPlanOpen    = ref(false)
let autoOpenTaskPlan  = true
const rightPanelWidth = ref(420)
const rightPanelResizing = ref(false)
const sessionBarWidth = ref(props.initialSessionBarWidth)
const sessionBarResizing = ref(false)
const sessionSearch = ref('')
const sessionHighlightIndex = ref(0)
const sessionSearchInputEl = ref<HTMLInputElement | null>(null)
const renameDialogVisible = ref(false)
const renameDraft = ref('')
const renameInputEl = ref<InstanceType<typeof SInput> | null>(null)
const compactMode = computed(() => {
  if (props.layoutMode === 'compact') return true
  if (props.layoutMode === 'wide') return false
  return props.alwaysCompact || isCompact.value
})
provideCompact(compactMode)

// ── Derived ──

const activeSession = computed<SessionItem | null>(
  () => sessions.value.find(s => s.id === activeProfileId.value) ?? null,
)

const isDraft = computed(() => activeProfileId.value === null)
const draftAgent = computed(() => {
  const agent = draftConfig.value.agent ?? ''
  if (!props.builtinAgentIds.length || props.builtinAgentIds.includes(agent)) return agent
  return props.builtinAgentIds[0]
})

const selectedAgent = computed(() => {
  if (isDraft.value) return draftAgent.value
  const session = activeSession.value
  if (!session || (!props.builtinAgentIds.length && session.agentOverride === null)) return ''
  return session.agent
})

const selectedSaver = computed(() => {
  if (isDraft.value) return draftConfig.value.saver || ''
  const session = activeSession.value
  return session && session.saverOverride !== null ? session.saver : ''
})

const thinksUrlPrefix = computed(() =>
  activeProfileId.value ? props.transport.getThinksUrlPrefix(activeProfileId.value) : null,
)

const tasksUrlPrefix = computed(() =>
  activeProfileId.value ? (props.transport.getTasksUrlPrefix?.(activeProfileId.value) ?? null) : null,
)

const contextWindow = computed<number | undefined>(() => {
  const agentId = activeSession.value?.agent
  const modelId = agentId ? settings.value.agents?.[agentId]?.model : undefined
  return modelId ? settings.value.models?.[modelId]?.contextWindow : undefined
})

const effectiveWorkPath = computed(() =>
  props.workPathLocked ? props.fixedWorkPath : ((isDraft.value ? draftConfig.value.workPath : activeSession.value?.workPath) || ''),
)

const fetchThinks = computed(() => props.transport.fetchThinks?.bind(props.transport))

const agentOptions = computed(() => {
  if (props.builtinAgentIds.length) {
    if (props.builtinAgentIds.length === 1 && (isDraft.value || activeSession.value?.agent === props.builtinAgentIds[0])) return []
    // 内置模式：下拉仅列内置 agent（不含「使用渠道默认值」）
    return props.builtinAgentIds.map(id => {
      const a = settings.value.agents?.[id]
      return { value: id, label: a?.name || id }
    })
  }
  return [
    { value: '', label: L.value.useChannelDefault },
    ...Object.entries(settings.value.agents || {}).map(([id, a]) => ({
      value: id,
      label: `${a.name || id}${a.type ? ` (${a.type})` : ''}`,
    })),
  ]
})

const saverOptions = computed(() => [
  { value: '', label: L.value.useChannelDefault },
  ...Object.entries(settings.value.savers || {}).map(([id, s]) => ({
    value: id,
    label: s.name || id,
  })),
])

const filteredSessions = computed<SessionItem[]>(() => {
  const q = sessionSearch.value.trim().toLowerCase()
  if (!q) return sessions.value
  return sessions.value.filter(s => {
    const name = (s.name || '').toLowerCase()
    const path = (s.workPath || '').toLowerCase()
    return name.includes(q) || path.includes(q)
  })
})

const highlightedProfileId = computed<string | null>(() => {
  const list = filteredSessions.value
  if (list.length === 0) return null
  const idx = Math.min(Math.max(sessionHighlightIndex.value, 0), list.length - 1)
  return list[idx]?.id ?? null
})

const archivedCount = computed(() => messages.value.filter(m => m.kind === MessageKind.Archive).length)
const displayedMessages = computed<StoredMessage[]>(() =>
  showArchived.value ? messages.value : messages.value.filter(m => m.kind !== MessageKind.Archive),
)
const taskPlan = computed(() => latestTaskPlan(messages.value))
const showTaskPlan = computed(() => taskPlanOpen.value && !!taskPlan.value)
const showRightPanel = computed(() => !isDraft.value && props.showWorkbench && rightPanelOpen.value && !showTaskPlan.value)

watch(taskPlan, (current, previous) => {
  if (!current) taskPlanOpen.value = false
  else if (autoOpenTaskPlan && current.callId !== previous?.callId) {
    taskPlanOpen.value = true
    autoOpenTaskPlan = false
  }
})

const rightPanelStyle = computed(() =>
  compactMode.value
    ? undefined
    : { width: `${rightPanelWidth.value}px` },
)

// ── Event handler ──

function handleEvent(evt: ChatEvent) {
  if ('profileId' in evt && evt.profileId !== activeProfileId.value) return
  switch (evt.type) {
    case ChatEventType.ConnectionStatus:
      if (!evt.online) resetStreamState()
      else {
        refreshVisibleSessions()
        if (activeProfileId.value) void restoreSessionStatus(loadGeneration)
      }
      break
    case ChatEventType.Human:
      isStreaming.value = true
      if (evt.data.steered) {
        pendingSteers.value = Math.max(0, pendingSteers.value - 1)
        streamingContent.value = ''
      } else if (!pendingAsk.value) {
        taskPlanOpen.value = false
        autoOpenTaskPlan = true
      }
      messages.value.push({ message: { role: MessageRole.Human, content: evt.data.content }, createdAt: Date.now() / 1000, kind: MessageKind.Normal })
      nextTick(() => chatAreaRef.value?.scrollToBottom(true))
      break
    case ChatEventType.Stream: {
      const { thinkId, content } = evt.data
      if (thinkId) {
        if (content.length) taskStreams.value[thinkId] = content
        else delete taskStreams.value[thinkId]
      } else {
        streamingContent.value = content
      }
      break
    }
    case ChatEventType.Message: {
      const { message, createdAt, thinkId, taskId, kind } = evt.data
      const msg: StoredMessage = { message, createdAt: createdAt ?? Date.now() / 1000, kind: kind ?? MessageKind.Normal }
      if (thinkId) msg.thinkId = thinkId
      if (taskId) msg.taskId = taskId
      messages.value.push(msg)
      streamingContent.value = ''
      break
    }
    case ChatEventType.ToolCall:
      pendingToolCall.value = evt.data
      break
    case ChatEventType.ApprovalDone:
      if (pendingToolCall.value?.approvalId === evt.data.id) pendingToolCall.value = null
      break
    case ChatEventType.Ask:
      askRevision++
      pendingAsk.value = evt.data
      break
    case ChatEventType.AskDone:
      if (pendingAsk.value?.id === evt.data.id) {
        askRevision++
        pendingAsk.value = null
        isStreaming.value = true
      }
      break
    case ChatEventType.Done:
      pendingSteers.value = 0
      pendingToolCall.value = null
      isStreaming.value = false
      streamingContent.value = ''
      taskStreams.value = {}
      loadUsage()
      break
    case ChatEventType.Error:
      messages.value.push({
        message: { role: MessageRole.System, content: `[Error] ${evt.data.message}` },
        createdAt: Date.now() / 1000,
        kind: MessageKind.Exception,
      })
      if (evt.data.steeringRejected) pendingSteers.value = Math.max(0, pendingSteers.value - 1)
      else {
        const ask = pendingAsk.value
        resetStreamState()
        pendingAsk.value = ask
        if (!ask && activeProfileId.value) void restoreSessionStatus(loadGeneration)
      }
      break
    case ChatEventType.Usage:
      usage.value = mergeUsage(usage.value, evt.data)
      break
  }
}

function mergeUsage(prev: UsageInfo | null, d: UsageData): UsageInfo {
  if (!prev) {
    return {
      inputTokens:  d.inputTokens,
      outputTokens: d.outputTokens,
      totalTokens:  d.totalTokens,
      lastInputTokens:  d.inputTokens,
      lastOutputTokens: d.outputTokens,
      lastTotalTokens:  d.totalTokens,
      cacheCreationTokens: d.cacheCreationTokens ?? 0,
      cacheReadTokens:     d.cacheReadTokens ?? 0,
    }
  }
  return {
    ...prev,
    lastInputTokens:     d.inputTokens,
    lastOutputTokens:    d.outputTokens,
    lastTotalTokens:     d.totalTokens,
    inputTokens:         prev.inputTokens  + d.inputTokens,
    outputTokens:        prev.outputTokens + d.outputTokens,
    totalTokens:         prev.totalTokens  + d.totalTokens,
    cacheCreationTokens: (prev.cacheCreationTokens ?? 0) + (d.cacheCreationTokens ?? 0),
    cacheReadTokens:     (prev.cacheReadTokens     ?? 0) + (d.cacheReadTokens     ?? 0),
  }
}

function resetStreamState() {
  isStreaming.value = false
  streamingContent.value = ''
  taskStreams.value = {}
  pendingToolCall.value = null
  pendingAsk.value = null
  pendingSteers.value = 0
}

// ── Session actions ──

function selectSession(id: string) {
  if (startingSession.value) return
  automationPage.value = null
  if (activeProfileId.value === id) return
  if (isDraft.value) composerKey.value++
  activeProfileId.value = id
}

function openAutomation(page: AutomationPage) {
  automationPage.value = page
  sidebarOpen.value = false
  settingsOpen.value = false
  compactMenuOpen.value = false
}

function setSidebarOpen(open: boolean) {
  sidebarOpen.value = open
  if (open) compactMenuOpen.value = false
}

function toggleSidebar() {
  sidebarOpen.value = !sidebarOpen.value
  if (sidebarOpen.value) {
    settingsOpen.value = false
    compactMenuOpen.value = false
    resetSessionSearch()
    refreshVisibleSessions()
    nextTick(() => sessionSearchInputEl.value?.focus())
  }
}

function resetSessionSearch() {
  sessionSearch.value = ''
  const list = sessions.value
  const activeIdx = list.findIndex(s => s.id === activeProfileId.value)
  sessionHighlightIndex.value = activeIdx >= 0 ? activeIdx : 0
}

function onSessionSearchInput() {
  sessionHighlightIndex.value = 0
}

function moveSessionHighlight(delta: number) {
  const len = filteredSessions.value.length
  if (len === 0) return
  const next = (sessionHighlightIndex.value + delta + len) % len
  sessionHighlightIndex.value = next
  nextTick(() => {
    const id = filteredSessions.value[next]?.id
    if (!id) return
    const el = document.querySelector(`.chatui-session-popover [data-profile-id="${id}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  })
}

function onSessionSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    moveSessionHighlight(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    moveSessionHighlight(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const id = highlightedProfileId.value
    if (id) {
      selectSession(id)
      sidebarOpen.value = false
    }
  } else if (e.key === 'Escape') {
    e.preventDefault()
    sidebarOpen.value = false
  }
}

function toggleSettings() {
  settingsOpen.value = !settingsOpen.value
  if (settingsOpen.value) {
    sidebarOpen.value = false
    compactMenuOpen.value = false
  }
}

function toggleCompactMenu() {
  compactMenuOpen.value = !compactMenuOpen.value
  if (compactMenuOpen.value) {
    sidebarOpen.value = false
    settingsOpen.value = false
  }
}

function closeRenameDialog() {
  renameDialogVisible.value = false
}

function openRenameDialog() {
  const session = activeSession.value
  if (!session) return
  compactMenuOpen.value = false
  renameDraft.value = session.name || ''
  renameDialogVisible.value = true
  nextTick(() => {
    const root = (renameInputEl.value as any)?.$el as HTMLElement | undefined
    const input = root instanceof HTMLInputElement ? root : root?.querySelector('input')
    input?.focus()
    input?.select()
  })
}

async function submitRenameDialog() {
  const session = activeSession.value
  const name = renameDraft.value.trim()
  if (!session || !name) return
  if (name !== (session.name || '')) {
    await onRenameSession(session.id, name)
  }
  closeRenameDialog()
}

async function deleteActiveSessionFromMenu() {
  const session = activeSession.value
  if (!session) return
  compactMenuOpen.value = false
  const label = session.name || L.value.untitledSession
  if (await confirm.show({
    title: L.value.deleteSession,
    content: tpl(L.value.confirmDeleteSession, { name: label }),
    error: true,
    cancelText: L.value.cancel,
  })) {
    await onDeleteSession(session.id)
  }
}

function onRenameDialogKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    void submitRenameDialog()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeRenameDialog()
  }
}

function setRightPanelOpen(open: boolean, persist = true) {
  rightPanelOpen.value = open
  if (persist && !compactMode.value) saveRightPanelOpenState(open)
}

function toggleRightPanel() {
  const open = !showRightPanel.value
  taskPlanOpen.value = false
  setRightPanelOpen(open)
  if (rightPanelOpen.value && compactMode.value) {
    sidebarOpen.value = false
    settingsOpen.value = false
    compactMenuOpen.value = false
  }
}

function clampRightPanelWidth(width: number): number {
  const contentWidth = contentEl.value?.clientWidth ?? 0
  if (contentWidth <= 0) return Math.max(280, width)
  const min = Math.min(280, Math.max(220, contentWidth * 0.35))
  const max = Math.max(min, contentWidth * 0.7)
  return Math.min(max, Math.max(min, width))
}

function startRightPanelResize(e: PointerEvent) {
  if (compactMode.value) return
  e.preventDefault()
  rightPanelResizing.value = true
  window.addEventListener('pointermove', onRightPanelResize)
  window.addEventListener('pointerup', stopRightPanelResize, { once: true })
}

function onRightPanelResize(e: PointerEvent) {
  if (!rightPanelResizing.value || !contentEl.value) return
  const rect = contentEl.value.getBoundingClientRect()
  rightPanelWidth.value = clampRightPanelWidth(rect.right - e.clientX)
}

function stopRightPanelResize() {
  rightPanelResizing.value = false
  window.removeEventListener('pointermove', onRightPanelResize)
}

function clampSessionBarWidth(width: number): number {
  const rootWidth = rootEl.value?.clientWidth ?? 0
  const min = 140
  const max = rootWidth > 0 ? Math.max(min, rootWidth * 0.5) : 480
  return Math.min(max, Math.max(min, width))
}

function startSessionBarResize(e: PointerEvent) {
  if (compactMode.value) return
  e.preventDefault()
  sessionBarResizing.value = true
  window.addEventListener('pointermove', onSessionBarResize)
  window.addEventListener('pointerup', stopSessionBarResize, { once: true })
}

function onSessionBarResize(e: PointerEvent) {
  if (!sessionBarResizing.value || !rootEl.value) return
  const rect = rootEl.value.getBoundingClientRect()
  sessionBarWidth.value = clampSessionBarWidth(e.clientX - rect.left)
}

function stopSessionBarResize() {
  sessionBarResizing.value = false
  window.removeEventListener('pointermove', onSessionBarResize)
}

watch(activeProfileId, async (id) => {
  emit('sessionChange', id)
  const gen = ++loadGeneration
  resetStreamState()
  sendError.value = ''
  taskPlanOpen.value = false
  autoOpenTaskPlan = true
  messages.value = []
  usage.value = null
  showArchived.value = false
  // The first query starts after this reset. There is no history to restore yet.
  if (!id || startingSession.value) return
  await Promise.all([loadHistory(gen), loadUsage(gen), restoreSessionStatus(gen)])
})

watch(compactMode, (compact) => {
  rightPanelOpen.value = compact ? false : loadRightPanelOpenState()
}, { immediate: true })

async function loadHistory(gen = ++loadGeneration) {
  const id = activeProfileId.value
  if (!id) return
  try {
    const data = await props.transport.getHistory(id)
    if (gen !== loadGeneration) return
    messages.value = data
    await nextTick()
    chatAreaRef.value?.scrollToBottom(true)
  } catch (e) {
    console.error('[ChatView] loadHistory', e)
  }
}

async function loadUsage(gen = ++loadGeneration) {
  const id = activeProfileId.value
  if (!id) { usage.value = null; return }
  try {
    const data = await props.transport.getUsage(id)
    if (gen !== loadGeneration) return
    usage.value = data
  } catch {
    if (gen === loadGeneration) usage.value = null
  }
}

async function restoreSessionStatus(gen = ++loadGeneration) {
  const id = activeProfileId.value
  if (!id) return
  const revision = askRevision
  try {
    const status = await props.transport.getSessionStatus(id)
    if (gen !== loadGeneration || revision !== askRevision) return
    pendingAsk.value = status?.pendingAsk ?? null
    if (!status) { isStreaming.value = false; return }
    isStreaming.value = !status.pendingAsk
    if (status.pendingApproval) {
      pendingToolCall.value = {
        approvalId: status.pendingApproval.id,
        name: status.pendingApproval.tool.name,
        args: status.pendingApproval.tool.args,
        remainSec: status.pendingApproval.remainSec,
        timeoutValue: status.pendingApproval.timeoutValue,
        approvalOnce: status.pendingApproval.tool.approvalOnce,
      }
    }
  } catch (e) {
    console.error('[ChatView] restoreSessionStatus', e)
  }
}

async function onDeleteSession(id: string) {
  try {
    await props.transport.deleteSession(id)
    sessionListRevision++
    sessions.value = sessions.value.filter(s => s.id !== id)
    if (activeProfileId.value === id) {
      const nextSession = sessions.value[0]
      if (nextSession) activeProfileId.value = nextSession.id
      else {
        draftConfig.value = {}
        composerKey.value++
        activeProfileId.value = null
      }
    }
  } catch (e) {
    console.error('[ChatView] deleteSession', e)
  }
}

async function onRenameSession(id: string, name: string) {
  try {
    await props.transport.updateSession(id, { name })
    sessionListRevision++
    const s = sessions.value.find(s => s.id === id)
    if (s) s.name = name
  } catch (e) {
    console.error('[ChatView] renameSession', e)
  }
}

function openNewSession() {
  if (startingSession.value) return
  automationPage.value = null
  draftOpened = true
  if (!isDraft.value) {
    draftConfig.value = {}
    composerKey.value++
    activeProfileId.value = null
  }
  sidebarOpen.value = false
  settingsOpen.value = false
  compactMenuOpen.value = false
  nextTick(() => chatAreaRef.value?.focusInput())
}

function sessionTitleFromFirstMessage(text: string): string {
  const normalized = text
    .replace(/\s+/g, ' ')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .trim()

  if (!normalized || normalized === '[attachment]') return L.value.attachment
  return normalized.length > 40 ? `${normalized.slice(0, 40)}…` : normalized
}

async function renameSessionFromFirstMessage(id: string, text: string) {
  const session = sessions.value.find(s => s.id === id)
  if (!session || session.name?.trim()) return

  const title = sessionTitleFromFirstMessage(text)
  if (title === session.name) return

  await onRenameSession(id, title)
}

// ── Config updates ──

async function onUpdateConfig(field: string, value: unknown) {
  // builtinAgentIds 模式下 agent 只能在白名单内切换（下拉已限制，此处防御本地状态漂移）
  if (field === 'agent' && props.builtinAgentIds.length
    && (typeof value !== 'string' || !props.builtinAgentIds.includes(value))) return
  if (startingSession.value) return
  const id = activeProfileId.value
  if (!id) {
    draftConfig.value = { ...draftConfig.value, [field]: value }
    return
  }
  try {
    const wireValue = value === undefined ? null : value
    await props.transport.updateSession(id, { [field]: wireValue } as Partial<SessionItem>)
    sessionListRevision++
    const s = sessions.value.find(s => s.id === id) as Record<string, unknown> | undefined
    if (!s) return
    if (field === 'agent' || field === 'saver') {
      s[`${field}Override`] = value || null
      s[field] = value || settings.value.channels?.web?.[field] || ''
    } else {
      s[field] = value
    }
  } catch (e) {
    console.error('[ChatView] updateConfig', e)
  }
}

function onOpenPathPicker(currentPath: string) {
  if (props.workPathLocked) return
  pathPickerRef.value?.open(currentPath)
}

async function onPathConfirmed(path: string) {
  if (props.workPathLocked) return
  await onUpdateConfig('workPath', path || undefined)
}

// ── Chat actions ──

const isCommandText = (text: string) => text.trimStart().startsWith('/')

function partsToDisplayText(parts: MessageContent): string {
  if (typeof parts === 'string') return parts || '[attachment]'
  const text = parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map(p => p.text)
    .filter(Boolean)
    .join('\n')
  return text || '[attachment]'
}

async function onSend(content: MessageContent, attachments: Attachment[]): Promise<boolean> {
  if (startingSession.value) return false
  if ((typeof content === 'string' ? !content : content.length === 0) && attachments.length === 0) return false

  let id = activeProfileId.value
  const isFirstMessage = !id
  const display = partsToDisplayText(content)
  const transport = props.transport
  sendError.value = ''

  try {
    if (!id) {
      draftOpened = true
      startingSession.value = true
      if (!await transport.canSendMessage()) throw new Error(L.value.disconnected)
      if (disposed) return false
      const options = { ...draftConfig.value, agent: draftAgent.value, name: sessionTitleFromFirstMessage(display) }
      const created = await transport.createSession(options)
      if (disposed) return false
      if (!created.id) throw new Error(L.value.createSession)
      id = created.id
      const defaults = settings.value.channels?.web
      const session: SessionItem = {
        id,
        profileId: id,
        name: options.name,
        createdAt: Date.now() / 1000,
        agent: options.agent || defaults?.agent || '',
        saver: options.saver || defaults?.saver || '',
        agentOverride: options.agent || null,
        saverOverride: options.saver || null,
        workPath: options.workPath,
        autoApproveAllTools: options.autoApproveAllTools,
        agenda: defaults?.agenda,
        memory: defaults?.memory,
      }
      sessionListRevision++
      sessions.value = [session, ...sessions.value.filter(item => item.id !== id)]
      activeProfileId.value = id
      await nextTick()
      if (disposed || activeProfileId.value !== id) return false
    }

    const isSteering = isStreaming.value
    const isCommand = attachments.length === 0 && isCommandText(display)
    if (isSteering) pendingSteers.value++
    const commandEcho: StoredMessage | undefined = !isSteering && isCommand
      ? { message: { role: MessageRole.Human, content: display }, createdAt: Date.now() / 1000, kind: MessageKind.Normal }
      : undefined
    if (commandEcho) {
      messages.value.push(commandEcho)
      nextTick(() => chatAreaRef.value?.scrollToBottom(true))
    }
    isStreaming.value = true
    try {
      const sent = await transport.sendMessage(id, content, attachments.length ? attachments : undefined)
      if (!sent) throw new Error(L.value.disconnected)
    } catch (e) {
      if (activeProfileId.value === id) {
        if (isSteering) pendingSteers.value = Math.max(0, pendingSteers.value - 1)
        else isStreaming.value = false
        if (commandEcho) {
          const index = messages.value.indexOf(commandEcho)
          if (index >= 0) messages.value.splice(index, 1)
        }
      }
      throw e
    }
    if (!isFirstMessage && !isSteering && !isCommand) void renameSessionFromFirstMessage(id, display)
    return true
  } catch (e) {
    if (activeProfileId.value === id) sendError.value = tpl(L.value.sendFailed, { message: e instanceof Error ? e.message : String(e) })
    return false
  } finally {
    if (isFirstMessage) startingSession.value = false
  }
}

function onApprove(payload: ToolApprovalPayload) {
  const id = activeProfileId.value
  if (!id) return
  pendingToolCall.value = null
  props.transport.approveToolCall(id, payload)
}

function onAnswer(payload: AskAnswerPayload) {
  const id = activeProfileId.value
  if (!id) return
  props.transport.answerAsk(id, payload)
}

function onAbort() {
  const id = activeProfileId.value
  if (!id) return
  props.transport.abort(id)
  isStreaming.value = false
  streamingContent.value = ''
}

// ── Session list refresh ──

async function loadSessionList() {
  while (!disposed) {
    const revision = sessionListRevision
    const list = await props.transport.listSessions()
    if (disposed) return
    // A local write completed while this snapshot was loading.
    if (revision !== sessionListRevision) continue

    const highlighted = highlightedProfileId.value
    sessions.value = list
    if (sidebarOpen.value) {
      sessionHighlightIndex.value = Math.max(0, filteredSessions.value.findIndex(s => s.id === highlighted))
    }

    const id = activeProfileId.value
    if (id && !list.some(session => session.id === id)) {
      draftConfig.value = {}
      composerKey.value++
      activeProfileId.value = null
    } else if (!sessionListLoaded && !id && !draftOpened) {
      activeProfileId.value = list.find(session => session.id === props.initialSessionId)?.id ?? null
    }
    sessionListLoaded = true
    return
  }
}

async function refreshSessions(manual = false) {
  if (disposed) return
  if (!sessionRefresh) {
    refreshingSessions.value = true
    sessionRefresh = loadSessionList().finally(() => {
      refreshingSessions.value = false
      sessionRefresh = undefined
    })
  }
  try {
    await sessionRefresh
  } catch (error) {
    if (manual && !disposed) {
      toast.show('error', tpl(L.value.sessionRefreshFailed, { message: error instanceof Error ? error.message : String(error) }))
    }
  }
}

function refreshVisibleSessions() {
  if (!document.hidden) void refreshSessions()
}

// ── Lifecycle ──

/** 仅补齐未指定或已删除的助手，保留服务端已有会话的助手选择。 */
async function enforceBuiltinAgents(list: SessionItem[]) {
  const allowed = props.builtinAgentIds
  if (!allowed.length) return
  const fallback = allowed[0]
  const mismatched = list.filter(x => !x.agent || (!allowed.includes(x.agent) && !settings.value.agents?.[x.agent]))
  const results = await Promise.allSettled(mismatched.map(async ({ id }) => {
    await props.transport.updateSession(id, { agent: fallback })
    sessionListRevision++
    const session = sessions.value.find(s => s.id === id)
    if (session) session.agent = fallback
  }))
  for (const r of results) {
    if (r.status === 'rejected') console.error('[ChatView] enforceBuiltinAgents', r.reason)
  }
}

onMounted(async () => {
  props.transport.onEvent(handleEvent)
  props.transport.connect()
  window.addEventListener('focus', refreshVisibleSessions)
  document.addEventListener('visibilitychange', refreshVisibleSessions)
  sessionRefreshTimer = window.setInterval(refreshVisibleSessions, SESSION_REFRESH_INTERVAL_MS)
  try {
    const [cfg] = await Promise.all([
      props.transport.getSettings(),
      refreshSessions(),
    ])
    if (disposed) return
    settings.value = cfg
    if (props.builtinAgentIds.length) void enforceBuiltinAgents(sessions.value)
  } catch (e) {
    console.error('[ChatView] init', e)
  }
  try {
    commands.value = (await props.transport.listCommands?.()) ?? []
  } catch (e) {
    console.error('[ChatView] listCommands', e)
  }
})

onBeforeUnmount(() => {
  disposed = true
  window.clearInterval(sessionRefreshTimer)
  window.removeEventListener('focus', refreshVisibleSessions)
  document.removeEventListener('visibilitychange', refreshVisibleSessions)
  props.transport.offEvent(handleEvent)
  props.transport.disconnect()
  window.removeEventListener('pointermove', onRightPanelResize)
  window.removeEventListener('pointermove', onSessionBarResize)
})

function loadRightPanelOpenState(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    const raw = localStorage.getItem(CHAT_VIEW_STATE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { version?: number; rightPanelOpen?: unknown }
    return parsed.version === 1 && parsed.rightPanelOpen === true
  } catch {
    return false
  }
}

function saveRightPanelOpenState(open: boolean): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CHAT_VIEW_STATE_KEY, JSON.stringify({ version: 1, rightPanelOpen: open }))
  } catch {
    // Non-fatal: panel open state is only a convenience preference.
  }
}
</script>

<template>
  <div ref="rootEl" class="chatui-root" :class="{ 'chatui-compact': compactMode, 'chatui-session-resizing': sessionBarResizing }">
    <!-- Compact mode: title opens the session drawer -->
    <template v-if="compactMode">
      <div class="chatui-compact-header">
        <button
          type="button"
          class="chatui-compact-title"
          :class="{ 'chatui-compact-title--active': sidebarOpen }"
          :title="L.sessionList"
          @click="toggleSidebar"
        >{{ automationPage ? L.sessionList : activeSession?.name || L.untitledSession }}</button>
        <div class="chatui-compact-actions">
          <button
            v-if="!automationPage && taskPlan"
            type="button"
            class="chatui-compact-action"
            :class="{ 'chatui-compact-action--active': showTaskPlan }"
            :title="L.taskPlan"
            :aria-label="L.taskPlan"
            :aria-expanded="showTaskPlan"
            @click="taskPlanOpen = !taskPlanOpen"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m2.5 4 1 1 1.8-2M7.5 4h6m-11 4h2.8m2.2 0h6m-11 4h2.8m2.2 0h6" />
            </svg>
          </button>
          <button
            v-if="!automationPage && activeProfileId"
            class="chatui-compact-action"
            :class="{ 'chatui-compact-action--active': compactMenuOpen }"
            :title="L.sessionActions"
            @click="toggleCompactMenu"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="10" r="1.4"/>
              <circle cx="10" cy="10" r="1.4"/>
              <circle cx="15" cy="10" r="1.4"/>
            </svg>
          </button>
          <button
            v-if="!automationPage && activeProfileId && showCompactSettings"
            class="chatui-compact-action"
            :class="{ 'chatui-compact-action--active': settingsOpen }"
            :title="L.settings"
            :aria-label="L.settings"
            :aria-expanded="settingsOpen"
            @click="toggleSettings"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9.59 3.94c.09-.54.56-.94 1.11-.94h2.6c.55 0 1.02.4 1.11.94l.21 1.28c.06.37.31.69.64.87l.22.13c.33.2.72.26 1.08.12l1.22-.46c.51-.19 1.09.01 1.37.49l1.3 2.25c.27.48.16 1.08-.26 1.43l-1 .83c-.3.24-.44.61-.43.99a7.72 7.72 0 0 1 0 .26c-.01.38.13.75.43.99l1 .83c.42.35.53.95.26 1.43l-1.3 2.25c-.28.48-.86.68-1.37.49l-1.22-.46c-.36-.13-.75-.07-1.08.12l-.22.13c-.33.18-.58.5-.64.87l-.21 1.28c-.09.54-.56.94-1.11.94h-2.6c-.55 0-1.02-.4-1.11-.94l-.21-1.28c-.06-.37-.31-.69-.64-.87l-.22-.13c-.33-.2-.72-.26-1.08-.12l-1.22.46c-.51.19-1.09-.01-1.37-.49l-1.3-2.25a1.13 1.13 0 0 1 .26-1.43l1-.83c.3-.24.44-.61.43-.99a7.72 7.72 0 0 1 0-.26c.01-.38-.13-.75-.43-.99l-1-.83a1.13 1.13 0 0 1-.26-1.43l1.3-2.25c.28-.48.86-.68 1.37-.49l1.22.46c.36.13.75.07 1.08-.12l.22-.13c.33-.18.58-.5.64-.87l.21-1.28Z"/>
              <path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/>
            </svg>
          </button>
          <button
            v-else-if="!automationPage && activeProfileId && showWorkbench"
            type="button"
            class="chatui-compact-action"
            :class="{ 'chatui-compact-action--active': showRightPanel }"
            :title="L.rightPanelToggle"
            :aria-label="L.rightPanelToggle"
            :aria-expanded="showRightPanel"
            @click="toggleRightPanel"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="3" width="12" height="10" rx="1.5"/>
              <line x1="10" y1="3" x2="10" y2="13"/>
            </svg>
          </button>
          <button class="chatui-compact-action" :title="L.newSession" :disabled="startingSession" @click="openNewSession">
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16h9a1.5 1.5 0 0 0 1.5-1.5V9"/>
              <path d="M13.5 3.8 16.2 6.5"/>
              <path d="m8.8 11.2 6.7-6.7"/>
            </svg>
          </button>
        </div>
      </div>
      <div v-if="compactMenuOpen" class="chatui-compact-menu-backdrop" @click="compactMenuOpen = false">
        <div class="chatui-compact-menu" @click.stop>
          <button
            type="button"
            class="chatui-compact-menu-item"
            :disabled="!activeSession"
            @click="openRenameDialog"
          >
            <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M11.5 4.5 15.5 8.5"/>
              <path d="M5 15l1.1-4.1 7.3-7.3a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2l-7.3 7.3L5 15Z"/>
              <path d="M4 17h12"/>
            </svg>
            <span>{{ L.renameSession }}</span>
          </button>
          <button
            type="button"
            class="chatui-compact-menu-item chatui-compact-menu-item--danger"
            :disabled="!activeSession"
            @click="deleteActiveSessionFromMenu"
          >
            <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 6h12"/>
              <path d="M8 6V4.8A1.8 1.8 0 0 1 9.8 3h.4A1.8 1.8 0 0 1 12 4.8V6"/>
              <path d="m7 8 .4 7"/>
              <path d="m13 8-.4 7"/>
              <path d="M6 6l.7 10A1.5 1.5 0 0 0 8.2 17h3.6a1.5 1.5 0 0 0 1.5-1.4L14 6"/>
            </svg>
            <span>{{ L.deleteSession }}</span>
          </button>
        </div>
      </div>
      <Transition name="chatui-drawer">
        <div v-if="sidebarOpen" class="chatui-compact-popover-backdrop" @click="setSidebarOpen(false)">
          <div class="chatui-compact-popover chatui-session-popover" @click.stop>
            <AutomationNav v-if="showAutomation" :active="automationPage" @select="openAutomation" />
            <div class="chatui-session-popover-search">
              <svg class="chatui-session-popover-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                <circle cx="7" cy="7" r="4.5"/>
                <path d="m10.5 10.5 3 3"/>
              </svg>
              <input
                ref="sessionSearchInputEl"
                v-model="sessionSearch"
                type="text"
                class="chatui-session-popover-search-input"
                :placeholder="L.sessionSearchPlaceholder"
                @input="onSessionSearchInput"
                @keydown="onSessionSearchKeydown"
              />
              <button
                v-if="sessionSearch"
                class="chatui-session-popover-search-clear"
                :title="L.cancel"
                @click="sessionSearch = ''; onSessionSearchInput(); sessionSearchInputEl?.focus()"
              >×</button>
              <SIconButton
                :disabled="refreshingSessions"
                :title="L.refresh"
                :aria-label="L.refresh"
                @click="refreshSessions(true)"
              >
                <span v-if="refreshingSessions" class="s-spinner" aria-hidden="true" />
                <svg v-else width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M13.5 3v3.5H10M13.4 6.5a5.5 5.5 0 1 0 0 3" />
                </svg>
              </SIconButton>
            </div>
            <SessionBar
              :sessions="filteredSessions"
              :active-profile-id="automationPage ? null : activeProfileId"
              :highlighted-profile-id="highlightedProfileId"
              :labels="labels"
              :show-header="false"
              :show-delete="false"
              created-at-layout="inline"
              :empty-message="sessionSearch ? L.sessionNoMatch : undefined"
              @select="(id: string) => { selectSession(id); setSidebarOpen(false) }"
              @delete="onDeleteSession"
              @rename="onRenameSession"
              @new-session="openNewSession"
            />
          </div>
        </div>
      </Transition>
      <Transition name="chatui-drawer">
        <div v-if="showCompactSettings && settingsOpen" class="chatui-compact-popover-backdrop" @click="settingsOpen = false">
          <div class="chatui-compact-popover chatui-settings-popover" @click.stop>

            <StatusBar
              v-if="activeProfileId"
              :usage="usage"
              :context-window="contextWindow"
              :labels="labels"
              :archived-count="archivedCount"
              v-model:show-archived="showArchived"
            >
              <template #actions-prepend>
                <slot name="status-actions" :session="activeSession" />
                <button
                  v-if="showWorkbench"
                  class="chatui-right-panel-toggle"
                  :class="{ 'chatui-right-panel-toggle--active': showRightPanel }"
                  :title="L.rightPanelToggle"
                  @click="toggleRightPanel"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="2" y="3" width="12" height="10" rx="1.5"/>
                    <line x1="10" y1="3" x2="10" y2="13"/>
                  </svg>
                </button>
              </template>
            </StatusBar>
          </div>
        </div>
      </Transition>
    </template>

    <!-- Non-compact: static sidebar -->
    <template v-else>
      <SessionBar
        :sessions="sessions"
        :active-profile-id="automationPage ? null : activeProfileId"
        :labels="labels"
        :width="sessionBarWidth"
        searchable
        :refreshing="refreshingSessions"
        @refresh="refreshSessions(true)"
        @select="selectSession"
        @delete="onDeleteSession"
        @rename="onRenameSession"
        @new-session="openNewSession"
      >
        <template #heading>
          <slot name="session-sidebar-heading" />
        </template>
        <template v-if="showAutomation" #navigation>
          <AutomationNav :active="automationPage" @select="openAutomation" />
        </template>
      </SessionBar>
      <div
        class="chatui-session-resizer"
        :class="{ 'chatui-session-resizer--active': sessionBarResizing }"
        @pointerdown="startSessionBarResize"
      />
    </template>

    <!-- Right panel -->
    <div class="chatui-main">
      <AutomationWorkspace
        v-if="automationPage"
        :page="automationPage"
        :session="activeSession"
        :settings="settings"
      />

      <!-- Status bar -->
      <StatusBar
        v-if="activeProfileId && !compactMode"
        v-show="!automationPage"
        :usage="usage"
        :context-window="contextWindow"
        :labels="labels"
        :archived-count="archivedCount"
        v-model:show-archived="showArchived"
      >
        <template #actions-prepend>
          <slot name="status-actions" :session="activeSession" />
          <button
            v-if="taskPlan"
            type="button"
            class="chatui-right-panel-toggle"
            :class="{ 'chatui-right-panel-toggle--active': showTaskPlan }"
            :title="L.taskPlan"
            :aria-label="L.taskPlan"
            :aria-expanded="showTaskPlan"
            @click="taskPlanOpen = !taskPlanOpen"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m2.5 4 1 1 1.8-2M7.5 4h6m-11 4h2.8m2.2 0h6m-11 4h2.8m2.2 0h6" />
            </svg>
          </button>
          <button
            v-if="showWorkbench"
            class="chatui-right-panel-toggle"
            :class="{ 'chatui-right-panel-toggle--active': showRightPanel }"
            :title="L.rightPanelToggle"
            @click="toggleRightPanel"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="3" width="12" height="10" rx="1.5"/>
              <line x1="10" y1="3" x2="10" y2="13"/>
            </svg>
          </button>
        </template>
      </StatusBar>

      <!-- Chat area + optional right panel -->
      <div v-show="!automationPage" ref="contentEl" class="chatui-content" :class="{ 'chatui-right-panel-resizing': rightPanelResizing }">
        <ChatArea
          :key="composerKey"
          ref="chatAreaRef"
          class="chatui-chatarea"
          :is-draft="isDraft"
          :submit-message="onSend"
          :send-error="sendError"
          :messages="displayedMessages"
          :is-streaming="isStreaming"
          :steering-pending="pendingSteers > 0"
          :streaming-content="streamingContent"
          :task-streams="taskStreams"
          :pending-tool-call="pendingToolCall"
          :pending-ask="pendingAsk"
          :thinks-url-prefix="thinksUrlPrefix"
          :tasks-url-prefix="tasksUrlPrefix"
          :labels="labels"
          :show-attachments="showAttachments"
          :fetch-thinks="fetchThinks"
          :auto-approve="!!(isDraft ? draftConfig.autoApproveAllTools : activeSession?.autoApproveAllTools)"
          :commands="commands"
          :agent="selectedAgent"
          :agent-options="agentOptions"
          :saver="selectedSaver"
          :saver-options="saverOptions"
          :hide-saver-select="hideSaverSelect"
          :work-path="effectiveWorkPath"
          :work-path-readonly="workPathLocked || !showWorkbench"
          @approve="onApprove"
          @answer="onAnswer"
          @abort="onAbort"
          @toggle-auto-approve="(v: boolean) => onUpdateConfig('autoApproveAllTools', v)"
          @update-agent="(v: string) => onUpdateConfig('agent', v)"
          @update-config="onUpdateConfig"
          @open-path-picker="onOpenPathPicker"
        />
        <TaskPlanPanel
          v-if="taskPlan && showTaskPlan"
          class="chatui-task-plan-pane"
          :steps="taskPlan.steps"
          :labels="labels"
          @close="taskPlanOpen = false"
        />
        <div v-else-if="showRightPanel" class="chatui-right-panel-pane" :style="rightPanelStyle">
          <div
            v-if="!compactMode"
            class="chatui-right-panel-resizer"
            :title="L.rightPanelToggle"
            @pointerdown="startRightPanelResize"
          />
          <div v-if="compactMode && showCompactSettings" class="chatui-right-panel-header">
            <span class="chatui-right-panel-title">{{ L.rightPanelToggle }}</span>
            <button class="chatui-right-panel-close" :title="L.close" @click="setRightPanelOpen(false, false)">×</button>
          </div>
          <WorkbenchPanel
            :transport="transport"
            :root="effectiveWorkPath"
            :labels="labels"
            :persist-key="activeProfileId ?? undefined"
            editable
          />
        </div>
      </div>
    </div>

    <!-- Modals -->
    <PathPickerModal
      v-if="showWorkbench && !workPathLocked"
      ref="pathPickerRef"
      :transport="transport"
      :labels="labels"
      @confirm="onPathConfirmed"
    />
    <SModal
      :show="renameDialogVisible"
      :title="L.renameSession"
      width="sm"
      class="chatui-rename-dialog"
      :mask-closable="false"
      @close="closeRenameDialog"
    >
      <div class="chatui-rename-hint">{{ L.renameSessionHint }}</div>
      <SInput
        ref="renameInputEl"
        v-model:value="renameDraft"
        :placeholder="L.sessionNamePlaceholder"
        autofocus
        @keydown="onRenameDialogKeydown"
      />
      <template #footer>
        <SButton type="outline" @click="closeRenameDialog">{{ L.cancel }}</SButton>
        <SButton :disabled="!renameDraft.trim()" @click="submitRenameDialog">{{ L.save }}</SButton>
      </template>
    </SModal>
  </div>
</template>

<style scoped>
.chatui-root {
  display: flex; height: 100%; overflow: hidden;
  font-family: var(--chatui-font-family);
  font-size: var(--chatui-font-size);
  color: var(--chatui-fg);
  background: var(--chatui-bg);
  position: relative;
}
.chatui-root.chatui-compact {
  flex-direction: column;
  --chatui-compact-header-height: 36px;
}
.chatui-main {
  flex: 1; display: flex; flex-direction: column; overflow: hidden;
  min-width: 0;
}

/* Chat area + right panel side-by-side */
.chatui-content {
  flex: 1; display: flex; overflow: hidden; min-height: 0;
  position: relative;
}
.chatui-right-panel-resizing,
.chatui-right-panel-resizing * {
  cursor: col-resize !important;
  user-select: none;
}
.chatui-root.chatui-session-resizing,
.chatui-root.chatui-session-resizing * {
  cursor: col-resize !important;
  user-select: none;
}
.chatui-session-resizer {
  width: 4px;
  margin-left: -2px;
  margin-right: -2px;
  flex-shrink: 0;
  position: relative;
  z-index: 3;
  cursor: col-resize;
  touch-action: none;
}
.chatui-session-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 1px;
  width: 1px;
  background: transparent;
  transition: background 0.15s;
}
.chatui-session-resizer:hover::after,
.chatui-session-resizer--active::after {
  background: var(--chatui-border-focus, var(--chatui-accent));
}
.chatui-chatarea {
  flex: 1; min-width: 0;
}
.chatui-task-plan-pane {
  flex: 0 0 min(250px, 40%);
  min-width: 0;
  border-inline-start: 1px solid var(--chatui-border);
}
.chatui-root.chatui-compact .chatui-content { flex-direction: column; }
.chatui-root.chatui-compact .chatui-task-plan-pane {
  order: -1;
  flex: 0 0 auto;
  max-height: min(34vh, 16rem);
  border-inline-start: 0;
  border-block-end: 1px solid var(--chatui-border);
}
.chatui-right-panel-pane {
  min-width: 280px;
  max-width: 70%;
  border-left: 1px solid var(--chatui-border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--chatui-bg);
  position: relative;
  flex-shrink: 0;
}
.chatui-right-panel-pane > :deep(.chatui-right-panel) { flex: 1; min-width: 0; }
.chatui-right-panel-resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -4px;
  width: 8px;
  z-index: 3;
  cursor: col-resize;
  touch-action: none;
}
.chatui-right-panel-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 1px;
  background: transparent;
  transition: background 0.15s;
}
.chatui-right-panel-resizer:hover::after,
.chatui-right-panel-resizing .chatui-right-panel-resizer::after {
  background: var(--chatui-border-focus, var(--chatui-accent));
}
.chatui-right-panel-header {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--chatui-border);
  background: var(--chatui-bg-surface);
  flex-shrink: 0;
}
.chatui-right-panel-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--chatui-fg);
}
.chatui-right-panel-close {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--chatui-fg-secondary);
  cursor: pointer;
  font-size: 18px;
  line-height: 1;
}
.chatui-right-panel-close:hover {
  background: var(--chatui-bg-hover);
  color: var(--chatui-fg);
}

.chatui-right-panel-toggle {
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; border: 1px solid var(--chatui-border); cursor: pointer;
  color: var(--chatui-fg-secondary);
  width: 26px;
  min-width: 26px;
  padding: 0;
  border-radius: 4px;
  height: 24px;
  font: inherit;
  line-height: 1;
  transition: background 0.15s, color 0.15s;
}
.chatui-right-panel-toggle:hover {
  background: var(--chatui-bg-hover);
  color: var(--chatui-fg);
}
.chatui-right-panel-toggle--active {
  background: var(--chatui-bg-active);
  color: var(--chatui-fg);
  border-color: var(--chatui-border-focus, var(--chatui-accent));
}

/* Compact: right panel overlays the chat content instead of shrinking it. */
.chatui-root.chatui-compact .chatui-right-panel-pane {
  position: absolute;
  inset: 0;
  z-index: 80;
  width: 100%;
  max-width: none;
  min-width: 0;
  height: 100%;
  border-left: none;
  border-top: none;
  box-shadow: 0 -12px 32px rgba(0, 0, 0, 0.22);
}

/* Compact header */
.chatui-compact-header {
  display: flex; align-items: center; gap: 8px;
  height: var(--chatui-compact-header-height);
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--chatui-border);
  background: var(--chatui-bg-surface);
  flex-shrink: 0;
  position: relative;
}
.chatui-compact-title {
  height: 26px;
  padding: 0 6px;
  margin-left: -6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font: inherit;
  font-size: 13px; font-weight: 600; color: var(--chatui-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  text-align: left;
  min-width: 0;
  flex: 1;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.chatui-compact-title:hover {
  background: var(--chatui-bg-hover);
}
.chatui-compact-title--active {
  background: var(--chatui-bg-active);
}
.chatui-compact-actions {
  display: inline-flex; align-items: center; gap: 4px;
  flex-shrink: 0;
}
.chatui-compact-action {
  width: 26px; height: 26px;
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; border: none; cursor: pointer;
  color: var(--chatui-fg-secondary);
  border-radius: 5px;
  padding: 0;
  transition: background 0.15s, color 0.15s;
}
.chatui-compact-action:hover {
  background: var(--chatui-bg-hover);
  color: var(--chatui-fg);
}
.chatui-compact-action--active {
  background: var(--chatui-bg-active);
  color: var(--chatui-fg);
}
.chatui-compact-menu-backdrop {
  position: absolute;
  top: var(--chatui-compact-header-height);
  left: 0; right: 0; bottom: 0;
  z-index: 98;
}
.chatui-compact-menu {
  position: absolute;
  top: 6px;
  right: 8px;
  min-width: 168px;
  padding: 6px;
  border: 1px solid var(--chatui-border);
  border-radius: 8px;
  background: var(--chatui-bg-surface);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
}
.chatui-compact-menu-item {
  width: 100%;
  height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--chatui-fg);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.chatui-compact-menu-item:hover:not(:disabled) {
  background: var(--chatui-bg-hover);
}
.chatui-compact-menu-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.chatui-compact-menu-item svg {
  flex-shrink: 0;
  color: var(--chatui-fg-secondary);
}
.chatui-compact-menu-item--danger {
  color: var(--chatui-btn-danger);
}
.chatui-compact-menu-item--danger svg {
  color: currentColor;
}
.chatui-compact-menu-item--danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--chatui-btn-danger) 14%, transparent);
}
.chatui-rename-dialog :deep(.s-modal-body) {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.chatui-rename-hint {
  font-size: 12px;
  color: var(--chatui-fg-secondary);
}

/* Compact popovers */
.chatui-compact-popover-backdrop {
  position: absolute;
  top: var(--chatui-compact-header-height);
  left: 0; right: 0; bottom: 0;
  z-index: 99;
  background: rgba(0, 0, 0, 0.22);
}
.chatui-compact-popover {
  position: absolute;
  top: 8px; left: 8px; right: 8px;
  max-height: min(70vh, calc(100% - 16px));
  z-index: 100;
  border: 1px solid var(--chatui-border);
  border-radius: 8px;
  background: var(--chatui-bg-surface);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}
.chatui-session-popover {
  display: flex;
  flex-direction: column;
}
.chatui-session-popover :deep(.chatui-session-bar) {
  width: 100%;
  max-height: min(320px, calc(100vh - 140px));
  border-right: none;
  flex: 1;
  min-height: 0;
}
.chatui-session-popover-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--chatui-border-subtle, var(--chatui-border));
  background: var(--chatui-bg-surface);
  flex-shrink: 0;
}
.chatui-session-popover-search-icon {
  flex-shrink: 0;
  color: var(--chatui-fg-secondary);
}
.chatui-session-popover-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  color: var(--chatui-fg);
  padding: 4px 0;
}
.chatui-session-popover-search-input::placeholder {
  color: var(--chatui-fg-secondary);
}
.chatui-session-popover-search-clear {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--chatui-fg-secondary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}
.chatui-session-popover-search-clear:hover {
  background: var(--chatui-bg-hover);
  color: var(--chatui-fg);
}
.chatui-settings-popover {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}
.chatui-settings-popover :deep(.chatui-config-toolbar) {
  border-bottom: 1px solid var(--chatui-border-subtle);
  padding: 8px;
}
.chatui-settings-popover :deep(.chatui-status-bar) {
  border-bottom: none;
  padding: 8px;
}
.chatui-settings-popover :deep(.chatui-toolbar-actions) {
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* Compact popover transitions */
.chatui-drawer-enter-active,
.chatui-drawer-leave-active {
  transition: opacity 0.25s ease;
}
.chatui-drawer-enter-active .chatui-compact-popover,
.chatui-drawer-leave-active .chatui-compact-popover {
  transition: transform 0.25s ease, opacity 0.25s ease;
}
.chatui-drawer-enter-from,
.chatui-drawer-leave-to {
  opacity: 0;
}
.chatui-drawer-enter-from .chatui-compact-popover,
.chatui-drawer-leave-to .chatui-compact-popover {
  opacity: 0;
  transform: translateY(-8px);
}
</style>
