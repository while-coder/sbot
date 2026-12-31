<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '@/shared/api'
import { store } from '@/shared/store'
import { profileManager } from '@/managers/profileManager'
import { settingsManager } from '@/managers/settingsManager'
import { mcpManager } from '@/managers/mcpManager'
import { modelManager } from '@/managers/modelManager'
import { saverManager } from '@/managers/saverManager'
import { SButton, SModal, SInput, STextarea, SSelect, SFormItem, SFormSection, SCollapse, SCollapseItem, SPageToolbar, SPageContent, SEntityList, STab, STabs, toast, confirm } from '@qingfeng346/ui-kit'
import FeishuAccount from './FeishuAccount.vue'
import QRCode from 'qrcode'
import { ApprovalTimeoutValue, IntentFilterMode, WEB_CHANNEL_ID, WEB_CHANNEL_TYPE, type ChannelConfig } from '@/shared/types'
import { isConfigFieldVisible, type ShowWhen } from '@/utils/configField'
import SaverViewModal from '@/components/modals/SaverViewModal.vue'
import AgendaListModal from '@/components/modals/AgendaListModal.vue'
import { PathPickerModal, WebSocketTransport } from '@sbot/chat-ui'
import SessionConfigOverridesEditor, { type SessionOverrides, type ConfigSource } from '@/components/SessionConfigOverridesEditor.vue'
import SessionDataConfigEditor, { type DataConfigValue } from '@/components/SessionDataConfigEditor.vue'

const { t } = useI18n()

// Render a field description as a hint, turning explicit http(s) URLs into clickable links.
// Escapes first, then only injects anchors for matched URLs — safe against HTML in descriptions.
function linkifyHint(text: string): string {
  const esc = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return esc.replace(
    /(https?:\/\/[^\s）)，。、]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>',
  )
}

interface PluginInfo {
  mode: 'chat' | 'notify' | 'both'
  type: string
  label: string
  builtin: boolean
  configSchema: Record<string, { label: string; type: string; required?: boolean; description?: string; default?: string | boolean | number; options?: Array<{ label: string; value: string }>; showWhen?: ShowWhen }>
  tools?: { name: string; label: string }[]
}

// 形状对齐 packages/backend/sbot ChannelSessionWithProfile：
// channel_session 行 + 关联 profile 的字段（profile 字段 null = 沿用 channel 默认）。
interface ChannelSessionRow {
  id: number
  channelId: string
  sessionId: string
  sessionName: string
  autoSessionName: string
  avatar: string
  profileId: number
  createdAt: number
  // ── 来自 profile（null = 沿用 channel）──
  agentId: string | null
  saver: string | null
  workPath: string | null
  streamVerbose: boolean | null
  autoApproveAllTools: boolean | null
  disableWorkspaceContext: boolean | null
  disableWorkspaceSkills: boolean | null
  disableWorkspaceMcp: boolean | null
  approvalTimeout: number | null
  approvalTimeoutValue: ApprovalTimeoutValue | null
  askTimeout: number | null
  askTimeoutMessage: string | null
  intentFilterMode: IntentFilterMode | null
  intentModel: string | null
  intentPrompt: string | null
  intentThreshold: number | null
  memory: string | null
  agenda: string | null
  // ── token 统计 ──
  inputTokens: number
  outputTokens: number
  totalTokens: number
  lastInputTokens: number
  lastOutputTokens: number
  lastTotalTokens: number
}

interface ProfileOption {
  id: number
  name: string
  autoForSessionId: number | null
  sessionCount?: number
}

interface UserRow {
  id: number
  userId: string
  openId: string
  userName: string
  avatar: string
  userInfo: string
  channelId: string
}


const pickerTransport = new WebSocketTransport()
const pickerLabels = computed(() => ({
  selectDirTitle: t('directory.select_dir_title'),
  myComputer: t('directory.my_computer'),
  upDir: t('directory.up_dir'),
  newFolder: t('directory.new_folder'),
  newFolderPlaceholder: t('directory.new_folder_placeholder'),
  selectThis: t('directory.select_this'),
  noSubdirs: t('directory.no_subdirs'),
  loading: t('common.loading'),
  cancel: t('common.cancel'),
}))

const plugins = ref<PluginInfo[]>([])

async function loadPlugins() {
  try {
    const res = await apiFetch('/api/channel-plugins')
    plugins.value = res.data || []
  } catch { /* ignore */ }
}
loadPlugins()

const currentSchema = computed(() => {
  const p = plugins.value.find(p => p.type === form.value.type)
  return p?.configSchema ?? {}
})
const visibleSchemaEntries = computed(() =>
  Object.entries(currentSchema.value).filter(([, field]) => isConfigFieldVisible(field, form.value.config)),
)

const currentToolOptions = computed(() => {
  const p = plugins.value.find(p => p.type === form.value.type)
  return (p?.tools ?? []).map(t => ({ value: t.name, label: t.label }))
})

const channels = computed(() => store.settings.channels || {})
const section = ref<'chat' | 'notify'>('chat')
const modeOf = (type: string) => plugins.value.find(p => p.type === type)?.mode
const capabilityColors = { both: 'green', chat: 'orange', notify: 'blue' }
const allChannels = computed(() => Object.entries(channels.value).map(([id, c]) => ({ id, ...(c as ChannelConfig), mode: modeOf(c.type) })))
const notificationTargets = computed(() => allChannels.value.filter(c => c.mode === 'notify'))
const channelList = computed(() => section.value === 'notify'
  ? notificationTargets.value
  : allChannels.value.filter(c => c.mode !== 'notify'))
const selectablePlugins = computed(() => plugins.value.filter(p => editingId.value ? p.type === form.value.type
  : !p.builtin && (section.value === 'notify' ? p.mode === 'notify' : p.mode !== 'notify')))
type ChannelEntry = ChannelConfig & { id: string }
const agentOptions  = computed(() => Object.entries(store.settings.agents   || {}).map(([id, a]) => ({ id, label: (a as any).name  || id, type: (a as any).type || '' })))
const saverOptions  = computed(() => Object.entries(store.settings.savers   || {}).map(([id, s]) => ({ id, label: (s as any).name  || id })))
const modelOptions  = modelManager.options
const memoryProfileOptions = computed(() => Object.entries(store.settings.memoryProfiles || {}).map(([id, p]) => ({ id, label: (p as any).name || id })))
const agendaProfileOptions  = computed(() => Object.entries(store.settings.agendaProfiles  || {}).map(([id, p]) => ({ id, label: (p as any).name || id })))

const saverViewModal     = ref<InstanceType<typeof SaverViewModal>>()
const agendaListModal    = ref<InstanceType<typeof AgendaListModal>>()
const pathPicker         = ref<InstanceType<typeof PathPickerModal>>()

const expandedChannels  = ref<string[]>([])
const channelTabs       = ref<Record<string, 'sessions' | 'users'>>({})

function getChannelTab(id: string): 'sessions' | 'users' { return channelTabs.value[id] ?? 'sessions' }
function setChannelTab(id: string, tab: 'sessions' | 'users') { channelTabs.value[id] = tab }
const sessionMap       = ref<Record<string, ChannelSessionRow[]>>({})
const userMap          = ref<Record<string, UserRow[]>>({})
const channelLoading   = ref<Record<string, boolean>>({})
const viewUser         = ref<UserRow | null>(null)

const editingSession = ref<ChannelSessionRow | null>(null)

interface ProfileFull extends ProfileOption {
  agentId?: string | null
  saver?: string | null
  workPath?: string | null
  streamVerbose?: boolean | null
  autoApproveAllTools?: boolean | null
  disableWorkspaceContext?: boolean | null
  disableWorkspaceSkills?: boolean | null
  disableWorkspaceMcp?: boolean | null
  approvalTimeout?: number | null
  approvalTimeoutValue?: ApprovalTimeoutValue | null
  askTimeout?: number | null
  askTimeoutMessage?: string | null
  intentFilterMode?: IntentFilterMode | null
  intentModel?: string | null
  intentPrompt?: string | null
  intentThreshold?: number | null
  memory?: string | null
  agenda?: string | null
}

const editingProfile = ref<ProfileFull | null>(null)
const originalOverrides = ref<SessionOverrides | null>(null)
const visibleProfiles = computed(() => profileManager.list.value as unknown as ProfileOption[])
const effectiveSources = ref<Partial<Record<keyof SessionOverrides, ConfigSource>>>({})
const effectiveResolved = ref<Partial<Record<keyof SessionOverrides, any>>>({})

const sessionForm = ref<{ name: string; overrides: SessionOverrides }>({
  name: '',
  overrides: emptyOverrides(),
})

function emptyOverrides(): SessionOverrides {
  return {
    agentId: null, saver: null,
    workPath: null, streamVerbose: null, autoApproveAllTools: null,
    disableWorkspaceContext: null, disableWorkspaceSkills: null, disableWorkspaceMcp: null,
    approvalTimeout: null, approvalTimeoutValue: null,
    askTimeout: null, askTimeoutMessage: null,
    intentFilterMode: null,
    intentModel: null, intentPrompt: null, intentThreshold: null,
    memory: null,
    agenda: null,
  }
}

function profileToOverrides(p: ProfileFull): SessionOverrides {
  const toTriBool = (v: any): boolean | null => v == null ? null : !!v
  return {
    agentId: p.agentId ?? null,
    saver: p.saver ?? null,
    workPath: p.workPath ?? null,
    streamVerbose: toTriBool(p.streamVerbose),
    autoApproveAllTools: toTriBool(p.autoApproveAllTools),
    disableWorkspaceContext: toTriBool(p.disableWorkspaceContext),
    disableWorkspaceSkills: toTriBool(p.disableWorkspaceSkills),
    disableWorkspaceMcp: toTriBool(p.disableWorkspaceMcp),
    approvalTimeout: p.approvalTimeout ?? null,
    approvalTimeoutValue: p.approvalTimeoutValue ?? null,
    askTimeout: p.askTimeout ?? null,
    askTimeoutMessage: p.askTimeoutMessage ?? null,
    intentFilterMode: p.intentFilterMode ?? null,
    intentModel: p.intentModel ?? null,
    intentPrompt: p.intentPrompt ?? null,
    intentThreshold: p.intentThreshold ?? null,
    memory: p.memory ?? null,
    agenda: p.agenda ?? null,
  }
}

const isCurrentProfileShared = computed(() => {
  const p = editingProfile.value
  return !!p && p.autoForSessionId == null && (p.sessionCount ?? 1) > 1
})
const isCurrentProfileAuto = computed(() => !!editingProfile.value?.autoForSessionId)

async function loadVisibleProfiles() {
  try {
    await profileManager.ensure(true)
  } catch { /* 失败时保留下拉旧值 */ }
}
void loadVisibleProfiles()

async function loadProfileFull(profileId: number): Promise<ProfileFull | null> {
  try {
    const res = await apiFetch(`/api/session-profiles/${profileId}`)
    return res.data as ProfileFull
  } catch { return null }
}

async function loadEffective(sessionId: number) {
  try {
    const res = await apiFetch(`/api/channel-sessions/${sessionId}/effective-config`)
    const d = res.data as any
    effectiveResolved.value = d?.resolved ?? {}
    effectiveSources.value = d?.sources ?? {}
    return d
  } catch {
    effectiveResolved.value = {}
    effectiveSources.value = {}
    return null
  }
}

async function openEditSession(s: ChannelSessionRow) {
  editingSession.value = s
  sessionForm.value = { name: s.sessionName || '', overrides: emptyOverrides() }
  originalOverrides.value = null
  editingProfile.value = null
  await loadVisibleProfiles()
  const eff = await loadEffective(s.id)
  if (eff?.profile) {
    // 用 GET /api/session-profiles/:id 拿 sessionCount，方便共享提示
    const pid = (eff.profile as any).id
    const full = await loadProfileFull(pid)
    if (full) {
      // 计算 sessionCount（visibleProfiles 不含 auto profile，对共享 visible 才有 sessionCount）
      const vp = visibleProfiles.value.find(v => v.id === pid)
      full.sessionCount = vp?.sessionCount ?? ((full as any).sessions?.length ?? 1)
      editingProfile.value = full
      sessionForm.value.overrides = profileToOverrides(full)
      originalOverrides.value = profileToOverrides(full)
    }
  }
}

async function selectProfile(targetId: number | 'default') {
  const s = editingSession.value
  if (!s) return
  try {
    if (targetId === 'default') {
      await apiFetch(`/api/channel-sessions/${s.id}/detach-profile`, 'POST', {})
      toast.show('success', t('channels.profile_detach_done'))
    } else {
      await apiFetch(`/api/channel-sessions/${s.id}`, 'PUT', { profileId: targetId })
    }
    await openEditSession(s)
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function cloneProfileFromCurrent() {
  const s = editingSession.value
  if (!s) return
  try {
    const name = `${s.sessionName || s.sessionId}-profile`
    await apiFetch(`/api/channel-sessions/${s.id}/clone-profile`, 'POST', { name })
    toast.show('success', t('channels.profile_clone_done'))
    await openEditSession(s)
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function saveSession() {
  const s = editingSession.value
  const p = editingProfile.value
  if (!s || !p) return

  const isWebSession = s.channelId === WEB_CHANNEL_ID
  const toProfilePayload = (overrides: SessionOverrides) => ({
    agentId: overrides.agentId,
    saver: overrides.saver,
    workPath: overrides.workPath,
    disableWorkspaceContext: overrides.disableWorkspaceContext,
    disableWorkspaceSkills: overrides.disableWorkspaceSkills,
    disableWorkspaceMcp: overrides.disableWorkspaceMcp,
    ...(isWebSession ? {
      autoApproveAllTools: overrides.autoApproveAllTools,
      approvalTimeout: overrides.approvalTimeout,
      approvalTimeoutValue: overrides.approvalTimeoutValue,
      askTimeout: overrides.askTimeout,
      askTimeoutMessage: overrides.askTimeoutMessage,
    } : { streamVerbose: overrides.streamVerbose }),
    intentFilterMode: overrides.intentFilterMode,
    intentModel: overrides.intentModel,
    intentPrompt: overrides.intentFilterMode === IntentFilterMode.Off || overrides.intentFilterMode === IntentFilterMode.All || overrides.intentModel == null ? null : overrides.intentPrompt,
    intentThreshold: overrides.intentFilterMode === IntentFilterMode.Off || overrides.intentFilterMode === IntentFilterMode.All || overrides.intentModel == null ? null : overrides.intentThreshold,
    memory: overrides.memory,
    agenda: overrides.agenda,
  })

  const profilePayload = toProfilePayload(sessionForm.value.overrides)
  const orig = originalOverrides.value
  const originalEquivalent = orig == null ? null : toProfilePayload(orig)
  const profileChanged = originalEquivalent == null
    || JSON.stringify(profilePayload) !== JSON.stringify(originalEquivalent)

  // 共享 profile 且确有变更时才弹警告
  if (profileChanged && isCurrentProfileShared.value) {
    const ok = await confirm.show({ title: t('channels.profile_shared_warn', { n: p.sessionCount }), error: true , content: ''})
    if (!ok) return
  }

  try {
    // session 自身只能改 sessionName / avatar
    await apiFetch(`/api/channel-sessions/${s.id}`, 'PUT', { sessionName: sessionForm.value.name.trim() })
    // 配置字段写到 profile（无变化则跳过）
    if (profileChanged) {
      await apiFetch(`/api/session-profiles/${p.id}`, 'PUT', profilePayload)
      // 同步内存行，避免列表保留旧值
      Object.assign(s, profilePayload)
    }
    s.sessionName = sessionForm.value.name.trim()
    toast.show('success', t('common.saved'))
    editingSession.value = null
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

function formatTokens(n: number): string {
  return n.toLocaleString()
}

function formatIntentFilterMode(mode?: IntentFilterMode | null): string {
  switch (mode ?? IntentFilterMode.Auto) {
    case IntentFilterMode.Off: return t('channels.intent_filter_mode_off')
    case IntentFilterMode.All: return t('channels.intent_filter_mode_all')
    case IntentFilterMode.Auto: return t('channels.intent_filter_mode_auto')
    default: return String(mode ?? '')
  }
}

function showIntentFilterModeChip(mode?: IntentFilterMode | null, model?: string | null): boolean {
  const resolved = mode ?? IntentFilterMode.Auto
  return resolved === IntentFilterMode.All || resolved === IntentFilterMode.Off || !!model
}

function intentFilterModeClass(mode?: IntentFilterMode | null): string {
  const resolved = mode ?? IntentFilterMode.Auto
  if (resolved === IntentFilterMode.All) return 'orange'
  if (resolved === IntentFilterMode.Off) return 'muted'
  return 'green'
}

const showModal = ref(false)
const editingId = ref<string | null>(null)
const emptyChannelForm = (type = ''): ChannelConfig => ({
  name: '', type, notifyChannelId: '', config: {}, agent: '', saver: '',
  workPath: '', streamVerbose: false, autoApproveAllTools: false,
  disableWorkspaceContext: false, disableWorkspaceSkills: false, disableWorkspaceMcp: false,
  approvalTimeout: 0, approvalTimeoutValue: ApprovalTimeoutValue.Deny,
  askTimeout: 0, askTimeoutMessage: '',
  intentFilterMode: IntentFilterMode.Auto,
  intentModel: '', intentPrompt: '', intentThreshold: 0.7,
  mergeWindow: 0,
})
const form = ref(emptyChannelForm())
const mcpServers = computed(() => mcpManager.list.value.filter(m => m.source === '全局'))
const mcpTools = ref<{ name: string; description?: string; parameters: Record<string, unknown> }[]>([])
const selectedMcpTool = computed(() => mcpTools.value.find(tool => tool.name === form.value.config.tool))
const loadingTools = ref(false)
const editingMcp = computed(() => showModal.value && form.value.type === 'mcp')
watch(editingMcp, active => {
  if (active) mcpManager.ensure().catch(e => toast.show('error', e.message))
})
watch(() => editingMcp.value && form.value.config.serverId, async (id, _, onCleanup) => {
  mcpTools.value = []
  loadingTools.value = !!id
  if (!id) return
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const res = await apiFetch(`/api/mcp/${encodeURIComponent(id)}/details`)
    if (!stale) mcpTools.value = res.data?.tools ?? []
  } catch (e: any) {
    if (!stale) toast.show('error', e.message)
  } finally {
    if (!stale) loadingTools.value = false
  }
})
const configureOnSave = ref(false)
const savedFeishuId = computed(() => {
  const id = editingId.value
  const saved = id && channels.value[id]?.config
  const current = form.value.config
  if (saved && (saved.domain || 'feishu') === 'feishu' &&
      saved.appId === current.appId?.trim() && saved.appSecret === current.appSecret?.trim()) return id
  return null
})
const notifyOnly = computed(() => modeOf(form.value.type) === 'notify')
const isWebForm = computed(() => form.value.type === WEB_CHANNEL_TYPE)

const channelDataConfig = computed<DataConfigValue>({
  get: () => ({
    agentId: form.value.agent || null,
    saver: form.value.saver || null,
    workPath: form.value.workPath || null,
    streamVerbose: form.value.streamVerbose ?? false,
    autoApproveAllTools: form.value.autoApproveAllTools ?? false,
    disableWorkspaceContext: form.value.disableWorkspaceContext ?? false,
    disableWorkspaceSkills: form.value.disableWorkspaceSkills ?? false,
    disableWorkspaceMcp: form.value.disableWorkspaceMcp ?? false,
    approvalTimeout: form.value.approvalTimeout && form.value.approvalTimeout > 0 ? form.value.approvalTimeout : null,
    approvalTimeoutValue: form.value.approvalTimeoutValue ?? ApprovalTimeoutValue.Deny,
    askTimeout: form.value.askTimeout && form.value.askTimeout > 0 ? form.value.askTimeout : null,
    askTimeoutMessage: form.value.askTimeoutMessage || null,
    intentFilterMode: form.value.intentFilterMode ?? IntentFilterMode.Auto,
    intentModel: form.value.intentModel || null,
    intentPrompt: form.value.intentPrompt || null,
    intentThreshold: form.value.intentThreshold ?? 0.7,
    memory: (form.value as any).memory ?? null,
    agenda: (form.value as any).agenda ?? null,
  }),
  set: (v) => {
    form.value.agent = v.agentId || ''
    form.value.saver = v.saver || ''
    form.value.workPath = v.workPath || ''
    form.value.streamVerbose = !!v.streamVerbose
    form.value.autoApproveAllTools = !!v.autoApproveAllTools
    form.value.disableWorkspaceContext = !!v.disableWorkspaceContext
    form.value.disableWorkspaceSkills = !!v.disableWorkspaceSkills
    form.value.disableWorkspaceMcp = !!v.disableWorkspaceMcp
    form.value.approvalTimeout = v.approvalTimeout ?? 0
    form.value.approvalTimeoutValue = v.approvalTimeoutValue ?? ApprovalTimeoutValue.Deny
    form.value.askTimeout = v.askTimeout ?? 0
    form.value.askTimeoutMessage = v.askTimeoutMessage || ''
    form.value.intentFilterMode = v.intentFilterMode ?? IntentFilterMode.Auto
    form.value.intentModel = v.intentModel || ''
    form.value.intentPrompt = v.intentPrompt || ''
    form.value.intentThreshold = v.intentThreshold ?? 0.7
    ;(form.value as any).memory = v.memory ?? undefined
    ;(form.value as any).agenda = v.agenda ?? undefined
  },
})
type ToolMode = 'default' | 'whitelist' | 'block'
const formTools = ref<string[]>([])
const formTriggerTools = ref<string[]>([])
const formToolsMode = ref<ToolMode>('default')
const formTriggerToolsMode = ref<ToolMode>('default')

const channelAdvancedBadge = computed(() => {
  let n = 0
  if (form.value.mergeWindow && form.value.mergeWindow > 0) n++
  if (formToolsMode.value !== 'default') n++
  if (formTriggerToolsMode.value !== 'default') n++
  return n || ''
})

function toolsToMode(arr: string[] | undefined): ToolMode {
  if (arr === undefined) return 'default'
  if (arr.length === 0) return 'block'
  return 'whitelist'
}
function modeToTools(mode: ToolMode, arr: string[]): string[] | undefined {
  if (mode === 'default') return undefined
  if (mode === 'block') return []
  return arr
}

async function loadChannelData(id: string) {
  channelLoading.value[id] = true
  try {
    const [sessRes, userRes] = await Promise.all([
      apiFetch(`/api/channel-sessions?channelId=${encodeURIComponent(id)}`),
      apiFetch(`/api/channel-users?channelId=${encodeURIComponent(id)}`),
    ])
    sessionMap.value[id] = (sessRes.data || []).map((s: any) => ({
      ...s,
      streamVerbose: s.streamVerbose == null ? null : !!s.streamVerbose,
      autoApproveAllTools: s.autoApproveAllTools == null ? null : !!s.autoApproveAllTools,
    }))
    userMap.value[id]    = userRes.data || []
  } catch (e: any) {
    toast.show('error', e.message)
    sessionMap.value[id] = []
    userMap.value[id]    = []
  } finally {
    channelLoading.value[id] = false
  }
}

async function onChannelExpand(item: ChannelEntry, expanded: boolean) {
  if (!expanded) return
  if ((item.id in sessionMap.value) || channelLoading.value[item.id]) return
  await loadChannelData(item.id)
}

async function refreshSessions(ids: string[]) {
  await Promise.all(ids.map(id => loadChannelData(id)))
}

async function removeSession(channelId: string, session: ChannelSessionRow) {
  if (!await confirm.show({ title: t('channels.confirm_delete_session', { name: session.sessionId }), error: true , content: ''})) return
  try {
    await apiFetch(`/api/channel-sessions/${session.id}`, 'DELETE')
    const list = sessionMap.value[channelId]
    if (list) sessionMap.value[channelId] = list.filter(s => s.id !== session.id)
    toast.show('success', t('common.deleted'))
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function removeUser(channelId: string, user: UserRow) {
  if (!await confirm.show({ title: t('users.confirm_delete', { name: user.userName || user.userId }), error: true , content: ''})) return
  try {
    await apiFetch(`/api/channel-users/${user.id}`, 'DELETE')
    const list = userMap.value[channelId]
    if (list) userMap.value[channelId] = list.filter(u => u.id !== user.id)
    toast.show('success', t('common.deleted'))
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

function formatUserInfo(raw: string) {
  try { return JSON.stringify(JSON.parse(raw), null, 2) } catch { return raw }
}

const passwordVisible = ref<Record<string, boolean>>({})

const actionState = ref<Record<string, { loading: boolean; qrUrl?: string; qrLink?: string; qrType?: 'image' | 'link'; status?: string; error?: string }>>({})

function clearActionState() {
  actionState.value = {}
}

async function triggerAction(key: string) {
  const channelId = editingId.value
  const type = form.value.type
  if (!type) { toast.show('error', '请先选择频道类型'); return }

  actionState.value[key] = { loading: true }
  try {
    const url = channelId
      ? `/api/channels/${channelId}/qrcode/${key}`
      : `/api/channel-plugins/${type}/qrcode/${key}`
    const res = await apiFetch(url, 'POST', form.value.config)
    const data = res.data
    if (data?.url) {
      let qrUrl = data.url
      let qrLink: string | undefined
      const qrType = data.type || 'link'
      if (qrType === 'link') {
        qrLink = data.url
        qrUrl = await QRCode.toDataURL(data.url, { width: 200, margin: 2 })
      }
      actionState.value[key] = { loading: false, qrUrl, qrLink, qrType: 'image', status: 'wait' }
      await waitForQRConfirm(key, channelId, type)
    } else {
      actionState.value[key] = { loading: false, status: 'done' }
    }
  } catch (e: any) {
    actionState.value[key] = { loading: false, error: e.message }
  }
}

async function waitForQRConfirm(key: string, channelId: string | null, type: string) {
  try {
    const url = channelId
      ? `/api/channels/${channelId}/qrcode/${key}/confirm`
      : `/api/channel-plugins/${type}/qrcode/${key}/confirm`
    const res = await apiFetch(url, 'POST')
    const data = res.data
    const s = actionState.value[key]
    if (!s) return
    s.status = data?.status
    if (data?.status === 'confirmed') {
      s.qrUrl = undefined
      if (data.credentials) {
        form.value.config[key] = data.credentials
        if (channelId) {
          const c = store.settings.channels?.[channelId]
          if (c) {
            if (!c.config) c.config = {}
            c.config[key] = data.credentials
          }
        }
      }
      toast.show('success', '登录成功，请记得保存')
    } else if (data?.status === 'expired') {
      s.qrUrl = undefined
      s.error = '二维码已过期，请重新生成'
    }
  } catch (e: any) {
    const s = actionState.value[key]
    if (s) s.error = e.message
  }
}

async function openAdd() {
  if (!store.settings.channelDefaults) {
    try {
      await settingsManager.refresh()
    } catch (e: any) {
      toast.show('error', e.message)
      return
    }
  }
  configureOnSave.value = false
  editingId.value = null
  clearActionState()
  const defaultType = selectablePlugins.value[0]?.type || ''
  form.value = { ...emptyChannelForm(defaultType), ...store.settings.channelDefaults }
  formTools.value = []
  formTriggerTools.value = []
  formToolsMode.value = 'default'
  formTriggerToolsMode.value = 'default'
  showModal.value = true
}

function openEdit(id: string) {
  const c = channels.value[id]
  configureOnSave.value = false
  editingId.value = id
  clearActionState()
  form.value = { name: c.name, type: c.type, notifyChannelId: c.notifyChannelId || '', config: { ...c.config }, agent: c.agent, saver: c.saver, workPath: c.workPath || '', streamVerbose: !!c.streamVerbose, autoApproveAllTools: !!c.autoApproveAllTools, disableWorkspaceContext: !!c.disableWorkspaceContext, disableWorkspaceSkills: !!c.disableWorkspaceSkills, disableWorkspaceMcp: !!c.disableWorkspaceMcp, approvalTimeout: c.approvalTimeout ?? 0, approvalTimeoutValue: c.approvalTimeoutValue ?? ApprovalTimeoutValue.Deny, askTimeout: c.askTimeout ?? 0, askTimeoutMessage: c.askTimeoutMessage || '', intentFilterMode: c.intentFilterMode ?? IntentFilterMode.Auto, intentModel: c.intentModel || '', intentPrompt: c.intentPrompt || '', intentThreshold: c.intentThreshold ?? 0.7, mergeWindow: c.mergeWindow || 0, memory: c.memory ?? store.settings.channelDefaults?.memory, agenda: c.agenda ?? store.settings.channelDefaults?.agenda }
  formTools.value = [...(c.tools ?? [])]
  formTriggerTools.value = [...(c.triggerTools ?? [])]
  formToolsMode.value = toolsToMode(c.tools)
  formTriggerToolsMode.value = toolsToMode(c.triggerTools)
  showModal.value = true
}

async function save(configureAccount = false) {
  if (!form.value.name.trim()) { toast.show('error', t('common.name_required')); return }
  if (notifyOnly.value) {
    const missing = visibleSchemaEntries.value.find(([key, field]) => field.required && !form.value.config[key]?.toString().trim())
    if (missing) { toast.show('error', missing[1].label + ' *'); return }
  }
  if (!notifyOnly.value && !form.value.agent) { toast.show('error', t('channels.select_agent')); return }
  if (!notifyOnly.value && !form.value.saver) { toast.show('error', t('channels.select_saver')); return }
  if (!notifyOnly.value && !isWebForm.value && formToolsMode.value === 'whitelist' && formTools.value.length === 0) { toast.show('error', t('channels.tools_whitelist_empty')); return }
  if (!notifyOnly.value && !isWebForm.value && formTriggerToolsMode.value === 'whitelist' && formTriggerTools.value.length === 0) { toast.show('error', t('channels.tools_whitelist_empty')); return }
  try {
    if (editingMcp.value) {
      const args = JSON.parse(form.value.config.template)
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(t('channels.mcp_object'))
    }
    const processedConfig: Record<string, any> = {}
    const schema = currentSchema.value
    for (const [key, val] of Object.entries(form.value.config)) {
      const ft = schema[key]?.type
      if (ft === 'qrcode') {
        if (val && typeof val === 'object') processedConfig[key] = val
        continue
      }
      if (val !== '' && val !== undefined && val !== null) processedConfig[key] = typeof val === 'string' ? val.trim() : val
    }
    const editedChannel = editingId.value ? channels.value[editingId.value] : undefined
    const payload: ChannelConfig = notifyOnly.value ? {
      name: form.value.name.trim(), type: form.value.type, config: processedConfig, agent: '', saver: '',
    } : {
      notifyChannelId: form.value.notifyChannelId || undefined,
      name: form.value.name.trim(),
      type: form.value.type,
      agent: form.value.agent,
      saver: form.value.saver,
      config: processedConfig,
      workPath: form.value.workPath?.trim() || undefined,
      streamVerbose: !isWebForm.value ? (form.value.streamVerbose || undefined) : undefined,
      autoApproveAllTools: isWebForm.value ? (form.value.autoApproveAllTools || undefined) : undefined,
      disableWorkspaceContext: form.value.disableWorkspaceContext || undefined,
      disableWorkspaceSkills: form.value.disableWorkspaceSkills || undefined,
      disableWorkspaceMcp: form.value.disableWorkspaceMcp || undefined,
      approvalTimeout: isWebForm.value ? (form.value.approvalTimeout && form.value.approvalTimeout > 0 ? form.value.approvalTimeout : undefined) : undefined,
      approvalTimeoutValue: isWebForm.value ? (form.value.approvalTimeout && form.value.approvalTimeout > 0 ? form.value.approvalTimeoutValue : undefined) : undefined,
      askTimeout: isWebForm.value ? (form.value.askTimeout && form.value.askTimeout > 0 ? form.value.askTimeout : undefined) : undefined,
      askTimeoutMessage: isWebForm.value ? (form.value.askTimeoutMessage?.trim() || undefined) : undefined,
      intentFilterMode: form.value.intentFilterMode ?? IntentFilterMode.Auto,
      intentModel: form.value.intentFilterMode === IntentFilterMode.Auto ? (form.value.intentModel || undefined) : undefined,
      intentPrompt: form.value.intentFilterMode === IntentFilterMode.Auto ? (form.value.intentPrompt?.trim() || undefined) : undefined,
      intentThreshold: form.value.intentFilterMode === IntentFilterMode.Auto && form.value.intentModel ? form.value.intentThreshold : undefined,
      mergeWindow: isWebForm.value ? undefined : form.value.mergeWindow || undefined,
      memory: form.value.memory || '',
      agenda: form.value.agenda || '',
      tools: isWebForm.value ? editedChannel?.tools : modeToTools(formToolsMode.value, formTools.value)?.filter(name => name !== '_ask'),
      triggerTools: isWebForm.value ? editedChannel?.triggerTools : modeToTools(formTriggerToolsMode.value, formTriggerTools.value)?.filter(name => name !== '_ask'),
    }

    if (editingId.value) {
      await apiFetch(`/api/settings/channels/${editingId.value}`, 'PUT', payload)
      if (store.settings.channels) store.settings.channels[editingId.value] = payload
    } else {
      const res = await apiFetch('/api/settings/channels', 'POST', payload)
      const id = res.data?.id
      if (id) {
        if (!store.settings.channels) store.settings.channels = {}
        const { id: _id, ...channel } = res.data
        store.settings.channels[id] = channel
        if (configureAccount) editingId.value = id
      }
    }
    toast.show('success', t('common.saved'))
    configureOnSave.value = configureAccount
    if (!configureAccount) showModal.value = false
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

function isBuiltin(id: string): boolean {
  const c = channels.value[id]
  if (!c) return false
  return plugins.value.some(p => p.type === c.type && p.builtin)
}

async function remove(id: string) {
  const c = channels.value[id]
  const label = c?.name || id
  if (!await confirm.show({ title: t('channels.confirm_delete', { name: label }), error: true , content: ''})) return
  try {
    await apiFetch(`/api/settings/channels/${id}`, 'DELETE')
    if (c?.saver) {
      // 顺带清理该频道的 saver thread 历史（失败不阻塞删除）
      await saverManager.clearHistory(c.saver, `${c.type}_${id}`).catch(() => {})
    }
    if (store.settings.channels) delete store.settings.channels[id]
    toast.show('success', t('common.deleted'))
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function sendTest(id: string) {
  try {
    await apiFetch(`/api/channels/${id}/test-notification`, 'POST', {})
    toast.show('success', t('channels.submitted'))
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function refresh() {
  try {
    await settingsManager.refresh()
    await loadPlugins()
    if (expandedChannels.value.length > 0) await refreshSessions(expandedChannels.value)
  } catch (e: any) {
    toast.show('error', e.message)
  }
}
</script>

<template>
  <div style="height:100%;display:flex;flex-direction:column;overflow:hidden">
    <STabs v-model:value="section">
      <STab name="chat" :tab="t('channels.chat_tab')" />
      <STab name="notify" :tab="t('channels.notify_tab')" />
    </STabs>
    <SPageToolbar>
      <SButton type="outline" size="small" @click="refresh">{{ t('common.refresh') }}</SButton>
      <SButton type="primary" size="small" @click="openAdd">{{ t(section === 'notify' ? 'channels.add_notify' : 'channels.add') }}</SButton>
    </SPageToolbar>

    <SPageContent>
      <SEntityList
        :items="channelList"
        row-key="id"
        :expandable="section === 'chat'"
        :expanded-keys="expandedChannels"
        @update:expanded-keys="expandedChannels = ($event as string[])"
        @expand="onChannelExpand"
        :empty-text="t('channels.empty')"
      >
        <template #title="{ item: c }">
          <span class="channel-card-name">{{ c.name }}</span>
          <span class="channel-card-type-badge">{{ plugins.find(p => p.type === c.type)?.label || c.type }}</span>
          <span v-if="c.mode" class="session-meta-chip"
            :class="capabilityColors[c.mode]"
            :title="t(`channels.capability_${c.mode}_hint`)">
            {{ t(`channels.capability_${c.mode}`) }}
          </span>
        </template>
        <template #aside="{ item: c }">
          <span v-if="section === 'chat'" class="channel-card-agent">{{ agentOptions.find(a => a.id === c.agent)?.label || c.agent || '-' }}</span>
        </template>
        <template #ops="{ item: c }">
          <SButton v-if="c.mode === 'notify'" type="outline" size="small" @click="sendTest(c.id)">{{ t('channels.send_test') }}</SButton>
          <SButton type="outline" size="small" @click="openEdit(c.id)">{{ t('common.edit') }}</SButton>
          <SButton v-if="!isBuiltin(c.id)" type="error" size="small" @click="remove(c.id)">{{ t('common.delete') }}</SButton>
        </template>
        <template #meta="{ item: c }">
          <span class="session-meta-id">{{ c.id }}</span>
          <span v-if="c.notifyChannelId" class="session-meta-chip">{{ t('channels.notify_target') }} · {{ channels[c.notifyChannelId]?.name || c.notifyChannelId }}</span>
          <template v-if="section === 'chat'">
          <span class="session-meta-chip">{{ t('common.storage') }}: {{ c.saver ? (saverOptions.find(s => s.id === c.saver)?.label || c.saver) : '-' }}</span>
          <span v-if="c.memory" class="session-meta-chip">{{ t('channels.memory_label') }}: {{ memoryProfileOptions.find(m => m.id === c.memory)?.label || c.memory }}</span>
          <span v-if="c.agenda" class="session-meta-chip">{{ t('channels.agenda_label') }}: {{ agendaProfileOptions.find(a => a.id === c.agenda)?.label || c.agenda }}</span>
          <span v-if="c.workPath" class="session-meta-chip blue">{{ t('directory.path_label') }}: {{ c.workPath }}</span>
          <span v-if="c.id !== WEB_CHANNEL_ID && c.streamVerbose" class="session-meta-chip green">{{ t('channels.stream_verbose') }}: {{ t('common.enabled') }}</span>
          <span v-if="c.id === WEB_CHANNEL_ID && c.autoApproveAllTools" class="session-meta-chip orange">{{ t('settings.auto_approve_all') }}: {{ t('common.enabled') }}</span>
          <span v-if="c.disableWorkspaceContext" class="session-meta-chip orange">{{ t('channels.workspace_context_off') }}</span>
          <span v-if="c.disableWorkspaceSkills" class="session-meta-chip orange">{{ t('channels.workspace_skills_off') }}</span>
          <span v-if="c.disableWorkspaceMcp" class="session-meta-chip orange">{{ t('channels.workspace_mcp_off') }}</span>
          <span v-if="c.id === WEB_CHANNEL_ID && c.approvalTimeout != null && c.approvalTimeout > 0" class="session-meta-chip">{{ t('channels.approval_timeout') }}: {{ c.approvalTimeout }} / {{ c.approvalTimeoutValue === ApprovalTimeoutValue.Allow ? t('channels.approval_timeout_value_allow') : t('channels.approval_timeout_value_deny') }}</span>
          <span v-if="c.id === WEB_CHANNEL_ID && c.askTimeout != null && c.askTimeout > 0" class="session-meta-chip">{{ t('channels.ask_timeout') }}: {{ c.askTimeout }}</span>
          <span v-if="c.id !== WEB_CHANNEL_ID && c.mergeWindow != null && c.mergeWindow > 0" class="session-meta-chip">{{ t('channels.merge_window') }}: {{ c.mergeWindow }}ms</span>
          <span v-if="showIntentFilterModeChip(c.intentFilterMode, c.intentModel)" class="session-meta-chip" :class="intentFilterModeClass(c.intentFilterMode)">{{ t('channels.intent_filter_mode') }}: {{ formatIntentFilterMode(c.intentFilterMode) }}</span>
          <span v-if="(c.intentFilterMode ?? IntentFilterMode.Auto) === IntentFilterMode.Auto && c.intentModel" class="session-meta-chip">{{ t('channels.intent_model') }}: {{ modelManager.nameOf(c.intentModel) }}</span>
          <span v-if="c.id !== WEB_CHANNEL_ID && c.tools !== undefined && (c.tools.length === 0 || c.tools.some(name => name !== '_ask'))" class="session-meta-chip" :class="c.tools.length ? '' : 'orange'">{{ t('channels.tools') }}: {{ c.tools.length ? c.tools.filter(name => name !== '_ask').map(n => plugins.find(p => p.type === c.type)?.tools?.find(t => t.name === n)?.label || n).join(', ') : t('channels.tools_blocked') }}</span>
          <span v-if="c.id !== WEB_CHANNEL_ID && c.triggerTools !== undefined && (c.triggerTools.length === 0 || c.triggerTools.some(name => name !== '_ask'))" class="session-meta-chip" :class="c.triggerTools.length ? '' : 'orange'">{{ t('channels.trigger_tools') }}: {{ c.triggerTools.length ? c.triggerTools.filter(name => name !== '_ask').map(n => plugins.find(p => p.type === c.type)?.tools?.find(t => t.name === n)?.label || n).join(', ') : t('channels.tools_blocked') }}</span>
          </template>
        </template>
        <template #expanded="{ item: c }">
          <STabs :value="getChannelTab(c.id)" @update:value="setChannelTab(c.id, $event as 'sessions' | 'users')">
            <STab name="sessions" :count="(sessionMap[c.id] || []).length" :tab="t('channels.sessions')" />
            <STab name="users" :count="(userMap[c.id] || []).length" :tab="t('channels.users')" />
          </STabs>
          <div class="channel-detail-body">
            <div v-if="channelLoading[c.id]" class="detail-empty">{{ t('common.loading') }}</div>
            <template v-else>
              <SEntityList
                v-if="getChannelTab(c.id) === 'sessions'"
                :items="sessionMap[c.id] || []"
                row-key="id"
                variant="sub"
                :empty-text="t('channels.no_sessions')"
              >
                <template #title="{ item: s }">
                  <img v-if="s.avatar" :src="s.avatar" class="session-avatar" />
                  <span class="session-item-name">{{ s.sessionName || s.autoSessionName || s.sessionId }}</span>
                  <span v-if="agentOptions.find(a => a.id === s.agentId)" class="session-item-agent">{{ agentOptions.find(a => a.id === s.agentId)?.label }}</span>
                  <span v-if="s.totalTokens > 0" class="session-item-tokens" :title="`${t('usage.total')}: ${formatTokens(s.totalTokens)} tokens\n  ${t('usage.input_tokens')}: ${formatTokens(s.inputTokens)} / ${t('usage.output_tokens')}: ${formatTokens(s.outputTokens)}` + (s.lastTotalTokens > 0 ? `\n${t('usage.last')}: ${formatTokens(s.lastTotalTokens)} tokens` : '')">{{ formatTokens(s.totalTokens) }} tok</span>
                </template>
                <template #ops="{ item: s }">
                  <SButton v-if="s.saver || c.saver" type="outline" size="small" @click="saverViewModal?.openByDbId(s.id, saverOptions.find(o => o.id === (s.saver || c.saver))?.label || (s.saver || c.saver))">{{ t('channels.history') }}</SButton>
                  <SButton v-if="s.agenda || c.agenda" type="outline" size="small" @click="agendaListModal?.openByAgendaId(s.agenda || c.agenda, s.sessionName || s.autoSessionName || s.sessionId)">{{ t('agenda.title') }}</SButton>
                  <SButton type="outline" size="small" @click="openEditSession(s)">{{ t('common.edit') }}</SButton>
                  <SButton type="error" size="small" @click="removeSession(c.id, s)">{{ t('common.delete') }}</SButton>
                </template>
                <template #meta="{ item: s }">
                  <span class="session-meta-id">{{ s.sessionId }}</span>
                  <span v-if="s.saver" class="session-meta-chip">{{ t('common.storage') }}: {{ saverOptions.find(o => o.id === s.saver)?.label || s.saver }}</span>
                  <span v-if="s.workPath" class="session-meta-chip blue">{{ t('directory.path_label') }}: {{ s.workPath }}</span>
                  <span v-if="s.channelId !== WEB_CHANNEL_ID && s.streamVerbose != null" class="session-meta-chip" :class="s.streamVerbose ? 'green' : 'muted'">{{ t('channels.stream_verbose') }}: {{ s.streamVerbose ? t('common.enabled') : t('common.disabled') }}</span>
                  <span v-if="s.channelId === WEB_CHANNEL_ID && s.autoApproveAllTools != null" class="session-meta-chip" :class="s.autoApproveAllTools ? 'orange' : 'muted'">{{ t('settings.auto_approve_all') }}: {{ s.autoApproveAllTools ? t('common.enabled') : t('common.disabled') }}</span>
                  <span v-if="s.channelId === WEB_CHANNEL_ID && s.approvalTimeout != null && s.approvalTimeout > 0" class="session-meta-chip">{{ t('channels.approval_timeout') }}: {{ s.approvalTimeout }} / {{ s.approvalTimeoutValue === ApprovalTimeoutValue.Allow ? t('channels.approval_timeout_value_allow') : t('channels.approval_timeout_value_deny') }}</span>
                  <span v-if="s.channelId === WEB_CHANNEL_ID && s.askTimeout != null && s.askTimeout > 0" class="session-meta-chip">{{ t('channels.ask_timeout') }}: {{ s.askTimeout }}</span>
                  <span v-if="showIntentFilterModeChip(s.intentFilterMode, s.intentModel)" class="session-meta-chip" :class="intentFilterModeClass(s.intentFilterMode)">{{ t('channels.intent_filter_mode') }}: {{ formatIntentFilterMode(s.intentFilterMode) }}</span>
                  <span v-if="(s.intentFilterMode ?? IntentFilterMode.Auto) === IntentFilterMode.Auto && s.intentModel" class="session-meta-chip">{{ t('channels.intent_model') }}: {{ modelManager.nameOf(s.intentModel) }}{{ s.intentThreshold != null ? ` · ${s.intentThreshold}` : '' }}</span>
                </template>
              </SEntityList>
              <SEntityList
                v-else
                :items="userMap[c.id] || []"
                row-key="id"
                variant="sub"
                :empty-text="t('channels.no_users')"
              >
                <template #title="{ item: u }">
                  <img v-if="u.avatar" :src="u.avatar" class="session-avatar" />
                  <span class="session-item-name">{{ u.userName || '-' }}</span>
                  <span class="session-meta-id">{{ u.userId }}</span>
                </template>
                <template #ops="{ item: u }">
                  <SButton type="outline" size="small" @click="viewUser = u">{{ t('common.view') }}</SButton>
                  <SButton type="error" size="small" @click="removeUser(c.id, u)">{{ t('common.delete') }}</SButton>
                </template>
              </SEntityList>
            </template>
          </div>
        </template>
      </SEntityList>
    </SPageContent>

    <!-- Channel add/edit drawer (slide-in panel, not a centered modal) -->
    <Transition name="drawer-fade">
      <div v-if="showModal" class="drawer-overlay" @click.self="showModal = false"></div>
    </Transition>
    <Transition name="drawer-slide">
      <div v-if="showModal" class="drawer-panel">
        <div class="drawer-header">
          <h3>{{ editingId ? t('channels.edit_title') : t('channels.add_title') }}</h3>
          <button class="drawer-close" @click="showModal = false">&times;</button>
        </div>
        <div class="drawer-body">
          <SFormSection :title="t('channels.section_basic')">
            <SFormItem v-if="editingId" :label="t('common.id')">
              <SInput :value="editingId" disabled class="cell-mono" />
            </SFormItem>
            <SFormItem :label="t('channels.display_name') + ' *'">
              <SInput v-model:value="form.name" :placeholder="t('channels.display_name_placeholder')" />
            </SFormItem>
            <SFormItem :label="t('channels.channel_type') + ' *'">
              <SSelect v-model:value="form.type" @change="form.config = {}" :disabled="!!editingId" :options="selectablePlugins.map(p => ({ value: p.type, label: p.label }))" />
            </SFormItem>
            <SFormItem v-if="!notifyOnly" :label="t('channels.notify_target')" :hint="t('channels.notify_hint')">
              <SSelect v-model:value="form.notifyChannelId" :options="[
                { value: '', label: t(modeOf(form.type) === 'chat' ? 'channels.replies_only' : 'channels.original_target') },
                ...notificationTargets.map(c => ({ value: c.id, label: c.name }))
              ]" />
            </SFormItem>
          </SFormSection>

          <SFormSection v-if="editingMcp" :title="t('channels.section_plugin')">
            <SFormItem :label="t('channels.mcp_server') + ' *'" :hint="mcpServers.length ? '' : t('channels.mcp_empty')">
              <SSelect v-model:value="form.config.serverId" @change="form.config.tool = ''"
                :options="mcpServers.map(m => ({ value: m.id, label: m.name }))" />
            </SFormItem>
            <SFormItem :label="t('channels.mcp_tool') + ' *'"
              :hint="loadingTools ? t('mcp.connecting') : form.config.serverId && !mcpTools.length ? t('mcp.no_tools') : selectedMcpTool?.description">
              <SSelect v-model:value="form.config.tool" :disabled="!mcpTools.length"
                :options="mcpTools.map(tool => ({ value: tool.name, label: tool.name }))" />
            </SFormItem>
            <details v-if="selectedMcpTool" class="mcp-parameters">
              <summary>{{ t('channels.mcp_schema') }}</summary>
              <pre>{{ JSON.stringify(selectedMcpTool.parameters, null, 2) }}</pre>
            </details>
            <SFormItem :label="t('channels.mcp_template') + ' *'" :hint="t('channels.mcp_hint', { text: '{{text}}' })">
              <STextarea v-model:value="form.config.template" :rows="6" resize="vertical"
                :placeholder="JSON.stringify({ text: '{{text}}' }, null, 2)" />
            </SFormItem>
          </SFormSection>
          <SFormSection v-else-if="Object.keys(currentSchema).length > 0" :title="t('channels.section_plugin')">
            <template v-for="[key, field] in visibleSchemaEntries" :key="key">
              <SFormItem v-if="field.type === 'qrcode'" :label="field.label">
                <div class="qrcode-block">
                  <SButton type="outline" :disabled="actionState[key]?.loading" @click="triggerAction(key as string)">
                    {{ actionState[key]?.loading ? '...' : field.label }}
                  </SButton>
                  <img v-if="actionState[key]?.qrUrl" :src="actionState[key]!.qrUrl" class="qr-img" />
                  <a v-if="actionState[key]?.qrLink" :href="actionState[key]!.qrLink" target="_blank" class="qr-link">打开二维码链接</a>
                  <span v-if="actionState[key]?.status === 'scaned'" class="qr-msg qr-msg-warn">已扫码，请在手机上确认...</span>
                  <span v-if="actionState[key]?.status === 'wait' && actionState[key]?.qrUrl" class="qr-msg qr-msg-muted">请扫描二维码</span>
                  <span v-if="actionState[key]?.status === 'confirmed'" class="qr-msg qr-msg-success">登录成功</span>
                  <span v-if="actionState[key]?.error" class="qr-msg qr-msg-error">{{ actionState[key]!.error }}</span>
                  <span v-if="field.description && !actionState[key]?.qrUrl" class="qr-msg qr-msg-muted">{{ field.description }}</span>
                </div>
              </SFormItem>
              <SFormItem v-else :label="field.label + (field.required ? ' *' : '')">
                <SSelect v-if="field.type === 'select'" v-model:value="form.config[key]" :options="(field.options ?? []).map(opt => ({ value: opt.value, label: opt.label }))" />
                <label v-else-if="field.type === 'boolean'" class="toggle-label">
                  <input type="checkbox" v-model="form.config[key]" />
                  <span>{{ field.description || '' }}</span>
                </label>
                <SInput v-else-if="field.type === 'number'" type="number" v-model:value.number="form.config[key]" :placeholder="field.description || ''" />
                <div v-else-if="field.type === 'password'" class="apikey-field">
                  <SInput v-model:value="form.config[key]" :placeholder="field.description || ''" :type="passwordVisible[key] ? 'text' : 'password'" class="apikey-input" />
                  <button type="button" class="apikey-toggle" @click="passwordVisible[key] = !passwordVisible[key]" :title="passwordVisible[key] ? t('common.hide') : t('common.show')">{{ passwordVisible[key] ? t('common.hide') : t('common.show') }}</button>
                </div>
                <SInput type="textarea" v-else-if="field.type === 'textarea'" v-model:value="form.config[key]" :placeholder="field.description || ''" />
                <SInput v-else v-model:value="form.config[key]" :placeholder="field.description || ''" />
                <template v-if="field.type !== 'boolean' && field.description" #hint>
                  <span v-html="linkifyHint(field.description || '')"></span>
                </template>
              </SFormItem>
            </template>
          </SFormSection>

          <template v-if="form.type === 'lark' && (form.config.domain || 'feishu') === 'feishu'">
            <FeishuAccount
              v-if="savedFeishuId"
              :key="savedFeishuId"
              :channel-id="savedFeishuId"
              :app-id="form.config.appId || ''"
              :configure-on-mount="configureOnSave"
              @configured="configureOnSave = false"
            />
            <SFormSection v-else :title="t('nav.feishu')">
              <SButton type="outline" :disabled="!form.config.appId || !form.config.appSecret" @click="save(true)">
                {{ t('feishu.save_and_configure') }}
              </SButton>
            </SFormSection>
          </template>

          <SessionDataConfigEditor v-if="!notifyOnly"
            v-model="channelDataConfig"
            mode="channel"
            :channel-type="form.type"
            :default-open-sections="['common', 'resources']"
            :agent-options="agentOptions"
            :saver-options="saverOptions"
            :model-options="modelOptions"
            :memory-profile-options="memoryProfileOptions"
            :agenda-profile-options="agendaProfileOptions"
            @browse-path="pathPicker?.open(channelDataConfig.workPath || '')"
          />

          <SCollapse v-if="!notifyOnly && !isWebForm">
          <SCollapseItem :title="t('channels.section_channel_advanced')" :badge="channelAdvancedBadge" name="channel-advanced">
            <SFormItem :label="t('channels.merge_window')" :hint="t('channels.merge_window_hint')">
              <SInput v-model:value.number="form.mergeWindow" type="number" placeholder="0" />
            </SFormItem>
            <template v-if="currentToolOptions.length > 0">
              <SFormItem :label="t('channels.tools')" :hint="t('channels.tools_hint')">
                <SSelect v-model:value="formToolsMode" :options="[
                  { value: 'default', label: t('channels.tools_mode_default') },
                  { value: 'whitelist', label: t('channels.tools_mode_whitelist') },
                  { value: 'block', label: t('channels.tools_mode_block') },
                ]" />
                <SSelect v-if="formToolsMode === 'whitelist'" multiple v-model:value="formTools" :options="currentToolOptions" />
              </SFormItem>
              <SFormItem :label="t('channels.trigger_tools')" :hint="t('channels.trigger_tools_hint')">
                <SSelect v-model:value="formTriggerToolsMode" :options="[
                  { value: 'default', label: t('channels.tools_mode_default') },
                  { value: 'whitelist', label: t('channels.tools_mode_whitelist') },
                  { value: 'block', label: t('channels.tools_mode_block') },
                ]" />
                <SSelect v-if="formTriggerToolsMode === 'whitelist'" multiple v-model:value="formTriggerTools" :options="currentToolOptions" />
              </SFormItem>
            </template>
          </SCollapseItem>
          </SCollapse>
        </div>
        <div class="drawer-footer">
          <SButton type="outline" @click="showModal = false">{{ t('common.cancel') }}</SButton>
          <SButton type="primary" @click="save()">{{ t('common.save') }}</SButton>
        </div>
      </div>
    </Transition>

    <!-- Edit session drawer -->
    <Transition name="drawer-fade">
      <div v-if="editingSession" class="drawer-overlay" @click.self="editingSession = null"></div>
    </Transition>
    <Transition name="drawer-slide">
      <div v-if="editingSession" class="drawer-panel">
        <div class="drawer-header">
          <h3>{{ t('channels.edit_session_title', { name: editingSession.sessionId }) }}</h3>
          <button class="drawer-close" @click="editingSession = null">&times;</button>
        </div>
        <div class="drawer-body">
          <SFormItem :label="t('channels.session_id')">
            <SInput :value="editingSession.sessionId" disabled class="cell-mono" />
          </SFormItem>
          <SFormItem :label="t('channels.auto_session_name')">
            <SInput :value="editingSession.autoSessionName" disabled />
          </SFormItem>
          <SFormItem :label="t('channels.session_name')">
            <SInput v-model:value="sessionForm.name" :placeholder="t('channels.session_name_placeholder')" />
          </SFormItem>

          <SFormItem :label="t('channels.profile')" :hint="t('channels.profile_hint')">
            <SSelect
              :value="isCurrentProfileAuto ? 'default' : String(editingProfile?.id ?? '')"
              @update:value="v => selectProfile(v === 'default' ? 'default' : Number(v))"
              :options="[{ value: 'default', label: t('channels.profile_none') }, ...visibleProfiles.map(p => ({ value: String(p.id), label: `${p.name}${p.sessionCount && p.sessionCount > 1 ? ` (${p.sessionCount})` : ''}` }))]"
            />
            <div class="profile-actions">
              <SButton v-if="isCurrentProfileAuto" type="outline" size="small" @click="cloneProfileFromCurrent">{{ t('channels.profile_clone') }}</SButton>
              <SButton v-else type="outline" size="small" @click="selectProfile('default')">{{ t('channels.profile_detach') }}</SButton>
            </div>
            <div v-if="isCurrentProfileShared && editingProfile" class="profile-shared-hint">
              ⓘ {{ t('channels.profile_shared_with', { n: (editingProfile.sessionCount ?? 1) - 1 }) }}
            </div>
          </SFormItem>

          <SessionConfigOverridesEditor
            v-model="sessionForm.overrides"
            :channel-type="channels[editingSession.channelId]?.type"
            :default-open-sections="['common']"
            :sources="effectiveSources"
            :resolved="effectiveResolved"
            :agent-options="agentOptions"
            :saver-options="saverOptions"
            :model-options="modelOptions"
            :memory-profile-options="memoryProfileOptions"
            :agenda-profile-options="agendaProfileOptions"
            @browse-path="pathPicker?.open(sessionForm.overrides.workPath || '')"
          />
        </div>
        <div class="drawer-footer">
          <SButton type="outline" @click="editingSession = null">{{ t('common.cancel') }}</SButton>
          <SButton type="primary" @click="saveSession">{{ t('common.save') }}</SButton>
        </div>
      </div>
    </Transition>

    <!-- View user modal -->
    <SModal :visible="!!viewUser" :title="viewUser ? t('users.detail_title', { name: viewUser.userName || viewUser.userId }) : ''" width="lg" @update:visible="v => { if (!v) viewUser = null }">
      <template v-if="viewUser">
        <SFormItem :label="t('common.id')">
          <SInput :value="String(viewUser.id)" disabled />
        </SFormItem>
        <SFormItem :label="t('users.user_id')">
          <SInput :value="viewUser.userId" disabled />
        </SFormItem>
        <SFormItem :label="t('users.open_id')">
          <SInput :value="viewUser.openId" disabled />
        </SFormItem>
        <SFormItem :label="t('users.username')">
          <SInput :value="viewUser.userName" disabled />
        </SFormItem>
        <SFormItem :label="t('users.channel')">
          <SInput :value="viewUser.channelId" disabled />
        </SFormItem>
        <SFormItem :label="t('users.user_info')">
          <STextarea :value="formatUserInfo(viewUser.userInfo)" disabled :rows="16" class="user-info-text" />
        </SFormItem>
      </template>
      <template #footer>
        <SButton type="outline" @click="viewUser = null">{{ t('common.close') }}</SButton>
      </template>
    </SModal>

    <SaverViewModal ref="saverViewModal" />
    <AgendaListModal ref="agendaListModal" />
    <PathPickerModal
      ref="pathPicker"
      nested
      :transport="pickerTransport"
      :labels="pickerLabels"
      @confirm="p => { if (editingSession) sessionForm.overrides.workPath = p; else form.workPath = p }"
      @error="msg => toast.show('error', msg)"
    />
  </div>
</template>

<style scoped>
.cell-mono { font-family: var(--sui-font-mono); font-size: var(--sui-fs-xs); }
.profile-actions { display: flex; gap: var(--sui-sp-2); margin-top: var(--sui-sp-2); }
.profile-shared-hint { margin-top: var(--sui-sp-2); font-size: var(--sui-fs-sm); color: var(--sui-fg-muted); }
.user-info-text :deep(textarea) { font-family: var(--sui-font-mono); font-size: var(--sui-fs-sm); }

.apikey-field { display: flex; gap: 0; }
.apikey-input { flex: 1; }
.apikey-input :deep(input) { border-radius: var(--sui-radius-md) 0 0 var(--sui-radius-md); border-right: none; }
.apikey-toggle {
  padding: 0 12px;
  font-size: var(--sui-fs-sm);
  background: var(--sui-bg-hover);
  border: 1px solid var(--sui-border-strong);
  border-radius: 0 var(--sui-radius-md) var(--sui-radius-md) 0;
  cursor: pointer;
  color: var(--sui-fg-muted);
  white-space: nowrap;
  transition: background .15s;
}
.apikey-toggle:hover { background: var(--sui-bg-active); }

.toggle-label {
  display: inline-flex;
  align-items: center;
  gap: var(--sui-sp-2);
  cursor: pointer;
}
.toggle-mt { margin-top: 4px; }

.path-row { display: flex; gap: var(--sui-sp-2); }
.path-input { flex: 1; }

.qrcode-block { display: flex; flex-direction: column; gap: var(--sui-sp-3); align-items: flex-start; }
.qr-img { width: 200px; height: 200px; border: 1px solid var(--sui-border); border-radius: var(--sui-radius-lg); }
.qr-link { font-size: var(--sui-fs-xs); color: var(--sui-fg-muted); }
.qr-msg { font-size: var(--sui-fs-sm); }
.qr-msg-warn { color: var(--sui-warning); }
.qr-msg-muted { color: var(--sui-fg-muted); }
.qr-msg-success { color: var(--sui-success); }
.qr-msg-error { color: var(--sui-error); }

.session-avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
}

/* Channel detail body — wraps tab content inside the expanded panel */
.channel-detail-body {
  padding: var(--sui-sp-4) var(--sui-sp-5);
  background: var(--sui-bg-subtle);
  max-height: 400px;
  overflow: auto;
}
.detail-empty {
  text-align: center;
  padding: var(--sui-sp-6);
  color: var(--sui-fg-disabled);
  font-size: var(--sui-fs-md);
}

/* Slot content reused inside SEntityList title/aside/meta */
.channel-card-name {
  font-size: var(--sui-fs-lg);
  font-weight: 600;
  color: var(--sui-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mcp-parameters { margin: 0 0 12px; font-size: 12px; }
.mcp-parameters summary { cursor: pointer; }
.mcp-parameters pre { max-height: 220px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.channel-card-type-badge {
  font-size: var(--sui-fs-xs);
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--sui-bg-hover);
  color: var(--sui-fg-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}
.channel-card-agent {
  font-size: var(--sui-fs-sm);
  color: var(--sui-fg-muted);
  margin-right: 4px;
}
.session-item-name {
  font-size: var(--sui-fs-md);
  font-weight: 500;
  color: var(--sui-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 280px;
}
.session-item-agent {
  font-size: var(--sui-fs-xs);
  color: var(--sui-fg-muted);
  white-space: nowrap;
}
.session-item-tokens {
  font-family: var(--sui-font-mono);
  font-size: var(--sui-fs-xs);
  color: var(--sui-fg-disabled);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.session-meta-id {
  font-family: var(--sui-font-mono);
  color: var(--sui-fg-disabled);
}
.session-meta-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 9px;
  background: var(--sui-bg-hover);
  color: var(--sui-fg-secondary);
  font-size: var(--sui-fs-xs);
  white-space: nowrap;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.session-meta-chip.blue { background: var(--sui-accent-soft); color: var(--sui-on-accent-soft); }
.session-meta-chip.green { background: #ecfdf5; color: #16a34a; }
.session-meta-chip.orange { background: #fff7ed; color: #c2410c; }
.session-meta-chip.muted { background: var(--sui-bg-subtle); color: var(--sui-fg-disabled); }

html[data-theme="dark"] .session-meta-chip.green { background: #14532d; color: #86efac; }
html[data-theme="dark"] .session-meta-chip.orange { background: #431407; color: #fdba74; }

@media (max-width: 768px) {
  .channel-detail-body { padding: var(--sui-sp-3) var(--sui-sp-4); }
  .session-meta-chip { max-width: 100%; }
}

/* Drawer (slide-in panel for channel add/edit) */
.drawer-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.3);
  z-index: var(--sui-z-modal);
}
.drawer-panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: 560px;
  max-width: 100vw;
  background: var(--sui-bg);
  z-index: calc(var(--sui-z-modal) + 1);
  display: flex;
  flex-direction: column;
  box-shadow: var(--sui-shadow-lg);
}
.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sui-sp-5) var(--sui-sp-6);
  border-bottom: 1px solid var(--sui-border);
  flex-shrink: 0;
}
.drawer-header h3 {
  font-size: var(--sui-fs-xl);
  font-weight: 600;
  color: var(--sui-fg);
}
.drawer-close {
  border: none;
  background: none;
  font-size: 22px;
  color: var(--sui-fg-muted);
  cursor: pointer;
  padding: 0 6px;
  line-height: 1;
}
.drawer-close:hover { color: var(--sui-fg); }
.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: var(--sui-sp-6);
}
.drawer-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--sui-sp-3);
  padding: var(--sui-sp-4) var(--sui-sp-6);
  border-top: 1px solid var(--sui-border);
  flex-shrink: 0;
}

.drawer-fade-enter-active,
.drawer-fade-leave-active { transition: opacity 0.3s ease; }
.drawer-fade-enter-from,
.drawer-fade-leave-to { opacity: 0; }
.drawer-slide-enter-active,
.drawer-slide-leave-active { transition: transform 0.3s ease; }
.drawer-slide-enter-from,
.drawer-slide-leave-to { transform: translateX(100%); }

html[data-theme="dark"] .drawer-overlay { background: rgba(0, 0, 0, 0.55); }
</style>
