<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '@/shared/api'
import { store } from '@/shared/store'
import { mcpManager } from '@/managers/mcpManager'
import { settingsManager } from '@/managers/settingsManager'
import { toast, confirm } from '@qingfeng346/ui-kit'
import { McpTransport } from '@/shared/types'
import type { McpEntry, McpTool } from '@/shared/types'
import { serverAddr } from '@/utils/mcpSchema'
import { sourceBadgeStyle } from '@/utils/badges'
import McpToolsModal from '@/components/modals/McpToolsModal.vue'
import McpOAuthModal from '@/components/modals/McpOAuthModal.vue'
import { SModal, SButton, SInput, SSelect, SFormItem, SFormSection, STab, STabs, SCheckCard, SEntityTable, type EntityTableColumn } from '@qingfeng346/ui-kit'

const { t } = useI18n()


const visible    = ref(false)
const agentName  = ref('')
const agentDisplayName = computed(() => (store.settings.agents?.[agentName.value] as any)?.name || agentName.value)

const servers       = ref<Record<string, McpEntry>>({})
const useAllMcp     = ref(false)
const origUseAll    = ref(false)
const agentGlobals  = ref<string[]>([])
const activeTab     = ref('all')
const selectedGlobals = ref<string[]>([])
const mcpExclude    = ref<string[]>([])
const origExclude   = ref<string[]>([])
const mcpSearch     = ref('')

// 每个 builtin/全局 MCP 的可选参数（K/V 字符串映射，类似 env）
const globalParams  = ref<Record<string, Record<string, string>>>({})
const origParams    = ref<Record<string, Record<string, string>>>({})

function paramsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a), bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  for (const k of ak) if (a[k] !== b[k]) return false
  return true
}

function paramsCount(id: string): number {
  return Object.keys(globalParams.value[id] || {}).length
}

const globalsChanged = computed(() => {
  if (useAllMcp.value !== origUseAll.value) return true
  if (!useAllMcp.value) {
    const a = [...selectedGlobals.value].sort().join(',')
    const b = [...agentGlobals.value].sort().join(',')
    if (a !== b) return true
  } else {
    const a = [...mcpExclude.value].sort().join(',')
    const b = [...origExclude.value].sort().join(',')
    if (a !== b) return true
  }
  const allIds = new Set([...Object.keys(globalParams.value), ...Object.keys(origParams.value)])
  for (const id of allIds) {
    if (!paramsEqual(globalParams.value[id] || {}, origParams.value[id] || {})) return true
  }
  return false
})

function isEnabled(id: string): boolean {
  return useAllMcp.value
    ? !mcpExclude.value.includes(id)
    : selectedGlobals.value.includes(id)
}

function toggleEnabled(id: string, enabled: boolean) {
  if (useAllMcp.value) {
    if (enabled) mcpExclude.value = mcpExclude.value.filter(n => n !== id)
    else if (!mcpExclude.value.includes(id)) mcpExclude.value = [...mcpExclude.value, id]
  } else {
    if (enabled) {
      if (!selectedGlobals.value.includes(id)) selectedGlobals.value = [...selectedGlobals.value, id]
    } else {
      selectedGlobals.value = selectedGlobals.value.filter(n => n !== id)
    }
  }
}

// ── Source tabs (mirrors AgentSkillsModal pattern) ────────────────
const allGlobalMcps = mcpManager.list

const sources = computed(() => {
  const seen = new Set<string>()
  for (const m of allGlobalMcps.value) if (m.source) seen.add(m.source)
  return Array.from(seen)
})

const filteredGlobalMcps = computed(() => {
  const list = activeTab.value === 'all'
    ? allGlobalMcps.value
    : allGlobalMcps.value.filter(m => m.source === activeTab.value)
  const q = mcpSearch.value.trim().toLowerCase()
  if (!q) return list
  return list.filter(m =>
    (m.name || '').toLowerCase().includes(q) || (m.description || '').toLowerCase().includes(q)
  )
})

const serversList = computed(() =>
  Object.entries(servers.value).map(([id, s]) => ({ id, ...(s as any) })),
)

const exclusiveColumns = computed<EntityTableColumn[]>(() => [
  { key: 'name',        label: t('common.name'),        primary: true, ellipsis: true, width: '200px' },
  { key: 'description', label: t('common.description'), ellipsis: true },
  { key: 'address',     label: t('mcp.address_col'),    ellipsis: true, width: '220px' },
  { key: 'ops',         label: t('common.ops'),         ops: true,     width: '260px' },
])

const globalColumns = computed<EntityTableColumn[]>(() => [
  { key: 'select',      label: '',                      width: '40px' },
  { key: 'name',        label: t('common.name'),        primary: true, width: '280px' },
  { key: 'description', label: t('common.description'), ellipsis: true },
  { key: 'ops',         label: t('common.ops'),         ops: true, width: '210px' },
])

const globalEmptyText = computed(() =>
  allGlobalMcps.value.length === 0 ? t('mcp.no_global') : t('mcp.no_match'),
)

function globalRowClass(row: { id: string }): string {
  return isEnabled(row.id) ? 'is-checked' : ''
}

function apiBase() {
  return `/api/agents/${encodeURIComponent(agentName.value)}/mcp`
}

async function load() {
  try {
    const agent = (store.settings.agents || {})[agentName.value]
    const isAll = agent?.mcp === '*'
    useAllMcp.value  = isAll
    origUseAll.value = isAll
    const [res] = await Promise.all([
      apiFetch(apiBase()),
      mcpManager.ensure(true),
    ])
    const rawServers: any[] = res.data?.servers || []
    servers.value = Object.fromEntries(rawServers.map(({ id, source: _s, ...rest }: any) => [id, rest]))
    const globalsFromApi: string[] = (res.data?.globals || []).map((m: any) => m.id)
    agentGlobals.value = isAll ? [] : globalsFromApi
    selectedGlobals.value = isAll ? [] : [...globalsFromApi]
    const rawExclude: string[] = Array.isArray((agent as any)?.mcpExclude) ? [...(agent as any).mcpExclude] : []
    mcpExclude.value = rawExclude
    origExclude.value = [...rawExclude]
    const initParams: Record<string, Record<string, string>> = {}
    const rawParams = (agent as any)?.mcpParams || {}
    for (const [name, p] of Object.entries(rawParams)) {
      if (p && typeof p === 'object' && Object.keys(p).length > 0) {
        initParams[name] = { ...(p as Record<string, string>) }
      }
    }
    globalParams.value = initParams
    origParams.value = JSON.parse(JSON.stringify(initParams))
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function saveGlobals() {
  try {
    const existing = (store.settings.agents || {})[agentName.value] || {}
    const mcpValue: any = useAllMcp.value ? '*' : [...selectedGlobals.value]
    const excludeSet = useAllMcp.value ? new Set(mcpExclude.value) : new Set<string>()
    const validIds = useAllMcp.value
      ? new Set(allGlobalMcps.value.map(m => m.id).filter(id => !excludeSet.has(id)))
      : new Set(selectedGlobals.value)
    const mcpParamsValue: Record<string, Record<string, string>> = {}
    for (const [id, p] of Object.entries(globalParams.value)) {
      if (validIds.has(id) && p && Object.keys(p).length > 0) {
        mcpParamsValue[id] = { ...p }
      }
    }
    const payload: any = { ...existing, mcp: mcpValue }
    if (Object.keys(mcpParamsValue).length > 0) payload.mcpParams = mcpParamsValue
    else delete payload.mcpParams
    if (useAllMcp.value && mcpExclude.value.length > 0) payload.mcpExclude = [...mcpExclude.value]
    else delete payload.mcpExclude
    await apiFetch(
      `/api/agents/${encodeURIComponent(agentName.value)}`,
      'PUT',
      payload,
    )
    await settingsManager.refresh()
    origUseAll.value = useAllMcp.value
    agentGlobals.value = useAllMcp.value ? [] : [...selectedGlobals.value]
    origExclude.value = useAllMcp.value ? [...mcpExclude.value] : []
    origParams.value = JSON.parse(JSON.stringify(globalParams.value))
    toast.show('success', t('common.saved'))
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

// ── Params sub-modal (per-MCP K/V like env) ──────────────────────
const showParamsModal = ref(false)
const paramsEditingId = ref<string>('')
const paramsRows      = ref<{ key: string; value: string }[]>([])

function openParams(id: string) {
  paramsEditingId.value = id
  const cur = globalParams.value[id] || {}
  paramsRows.value = Object.entries(cur).map(([key, value]) => ({ key, value }))
  showParamsModal.value = true
}

function saveParams() {
  const id = paramsEditingId.value
  const obj = Object.fromEntries(
    paramsRows.value.filter(r => r.key.trim()).map(r => [r.key.trim(), r.value])
  )
  const next = { ...globalParams.value }
  if (Object.keys(obj).length > 0) next[id] = obj
  else delete next[id]
  globalParams.value = next
  showParamsModal.value = false
}

async function viewGlobalTools(id: string) {
  toolsTitle.value = mcpManager.nameOf(id)
  toolsList.value = []
  toolsLoading.value = true

  showToolsModal.value = true
  try {
    const res = await apiFetch(`/api/mcp/${encodeURIComponent(id)}/details`, 'GET')
    toolsList.value = res.data?.tools || []
  } catch (e: any) {
    toast.show('error', e.message)
    showToolsModal.value = false
  } finally {
    toolsLoading.value = false
  }
}

// ── MCP Edit Modal ───────────────────────────────────────────────
const showModal   = ref(false)
const editingName = ref<string | null>(null)
const form = ref({
  name: '', type: McpTransport.Http, url: '',
  headers: {} as Record<string, string>,
  command: '', args: [] as string[],
  env: {} as Record<string, string>,
  cwd: '', toolTimeout: '', description: '', oauth: false,
})
const headerRows = ref<{ key: string; value: string }[]>([])
const argsList   = ref<string[]>([])
const envRows    = ref<{ key: string; value: string }[]>([])

function syncFromForm() {
  headerRows.value = Object.entries(form.value.headers).map(([key, value]) => ({ key, value }))
  argsList.value   = [...form.value.args]
  envRows.value    = Object.entries(form.value.env).map(([key, value]) => ({ key, value }))
}
function syncToForm() {
  form.value.headers = Object.fromEntries(headerRows.value.filter(r => r.key).map(r => [r.key, r.value]))
  form.value.args    = argsList.value.filter(a => a)
  form.value.env     = Object.fromEntries(envRows.value.filter(r => r.key).map(r => [r.key, r.value]))
}
function openAdd() {
  editingName.value = null
  form.value = { name: '', type: McpTransport.Http, url: '', headers: {}, command: '', args: [], env: {}, cwd: '', toolTimeout: '', description: '', oauth: false }
  syncFromForm()
  showModal.value = true
}
function openEdit(id: string) {
  const s = servers.value[id]
  editingName.value = id
  form.value = {
    name: (s as any).name || id, type: s.type || 'http', url: s.url || '',
    headers: { ...(s.headers || {}) }, command: s.command || '',
    args: [...(s.args || [])], env: { ...(s.env || {}) },
    cwd: s.cwd || '', toolTimeout: s.toolTimeout ? String(s.toolTimeout) : '',
    oauth: s.oauth === true,
    description: (s as any).description || '',
  }
  syncFromForm()
  showModal.value = true
}
async function save() {
  if (!form.value.name.trim()) { toast.show('error', t('common.name_required')); return }
  syncToForm()
  try {
    const { name, type, url, headers, command, args, env, cwd, toolTimeout, description } = form.value
    const config: McpEntry = { type, name: name.trim() } as any
    if (type === McpTransport.Http || type === McpTransport.Sse) {
      if (!url.trim()) { toast.show('error', t('mcp.error_url')); return }
      config.url = url.trim()
      if (type === McpTransport.Http && form.value.oauth) config.oauth = true
      if (Object.keys(headers).length > 0) config.headers = headers
    } else {
      if (!command.trim()) { toast.show('error', t('mcp.error_command')); return }
      config.command = command.trim()
      if (args.length > 0) config.args = args
      if (Object.keys(env).length > 0) config.env = env
      if (cwd.trim()) config.cwd = cwd.trim()
    }
    if (toolTimeout) config.toolTimeout = parseInt(toolTimeout)
    if (description.trim()) (config as any).description = description.trim()
    if (editingName.value) {
      await apiFetch(`${apiBase()}/${encodeURIComponent(editingName.value)}`, 'PUT', config)
    } else {
      await apiFetch(apiBase(), 'POST', config)
    }
    toast.show('success', t('common.saved'))
    showModal.value = false
    await load()
  } catch (e: any) {
    toast.show('error', e.message)
  }
}
async function remove(id: string) {
  const displayName = (servers.value[id] as any)?.name || id
  if (!await confirm.show({ title: t('mcp.confirm_delete', { name: displayName }), error: true , content: ''})) return
  try {
    await apiFetch(`${apiBase()}/${encodeURIComponent(id)}`, 'DELETE')
    toast.show('success', t('common.deleted'))
    await load()
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

// ── Auto-approve tools (agent-level) ────────────────────────────
function getAgentAutoApproveTools(): string[] {
  return ((store.settings.agents || {})[agentName.value] as any)?.autoApproveTools ?? []
}

function isAutoApproved(toolName: string): boolean {
  return getAgentAutoApproveTools().includes(toolName)
}

const allToolsApproved = computed(() =>
  toolsList.value.length > 0 && toolsList.value.every(tool => isAutoApproved(tool.name))
)

async function saveAutoApprove(next: string[]) {
  try {
    const existing = (store.settings.agents || {})[agentName.value] || {}
    await apiFetch(
      `/api/agents/${encodeURIComponent(agentName.value)}`,
      'PUT',
      { ...existing, autoApproveTools: next },
    )
    await settingsManager.refresh()
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

async function toggleAutoApprove(toolName: string) {
  const current = getAgentAutoApproveTools()
  const next = current.includes(toolName)
    ? current.filter((n: string) => n !== toolName)
    : [...current, toolName]
  await saveAutoApprove(next)
}

async function approveAll() {
  const names = toolsList.value.map(t => t.name)
  const current = getAgentAutoApproveTools()
  const next = Array.from(new Set([...current, ...names]))
  await saveAutoApprove(next)
}

async function revokeAll() {
  const names = new Set(toolsList.value.map(t => t.name))
  const next = getAgentAutoApproveTools().filter((n: string) => !names.has(n))
  await saveAutoApprove(next)
}

// ── Tools Viewer ─────────────────────────────────────────────────
const showToolsModal = ref(false)
const toolsTitle     = ref('')
const toolsList      = ref<McpTool[]>([])
const toolsLoading   = ref(false)

const oauthId = ref('')
const showOAuth = ref(false)

function authorize(id: string) {
  oauthId.value = id
  showOAuth.value = true
}

async function checkOAuth() {
  await load()
  await viewTools(oauthId.value)
}

async function viewTools(id: string) {
  toolsTitle.value = (servers.value[id] as any)?.name || id
  toolsList.value = []
  toolsLoading.value = true

  showToolsModal.value = true
  try {
    const res = await apiFetch(`/api/agents/${encodeURIComponent(agentName.value)}/mcp/${encodeURIComponent(id)}/details`, 'GET')
    toolsList.value = res.data?.tools || []
  } catch (e: any) {
    toast.show('error', e.message)
    showToolsModal.value = false
  } finally {
    toolsLoading.value = false
  }
}

// ── Public API ───────────────────────────────────────────────────
function open(name: string) {
  agentName.value       = name
  servers.value         = {}
  agentGlobals.value    = []
  selectedGlobals.value = []
  mcpExclude.value      = []
  origExclude.value     = []
  activeTab.value       = 'all'
  mcpSearch.value       = ''
  visible.value         = true
  load()
}

defineExpose({ open })
</script>

<template>
  <template v-if="visible">
    <!-- ── Main modal ──────────────────────────────────────────── -->
    <SModal v-model:show="visible" :title="`${agentDisplayName} — ${t('agents.mcp_title')}`" width="xl">
      <!-- Tab bar（新 SModal 无 toolbar 插槽，内联到默认插槽顶部） -->
      <div class="modal-toolbar" style="padding-bottom:0;margin-bottom:0;border-bottom:none">
        <STabs v-model:value="activeTab" style="flex:1;padding:0;border:none;background:transparent">
          <STab name="all" :count="allGlobalMcps.length" :tab="t('common.all')" />
          <STab
            v-for="src in sources"
            :key="src"
            :name="src"
            :count="allGlobalMcps.filter((m: { source?: string }) => m.source === src).length"
            :tab="src"
          />
          <STab :name="t('agents.mcp_exclusive_tab')" :count="Object.keys(servers).length" :tab="t('agents.mcp_exclusive_tab')" />
        </STabs>
        <SButton type="outline" size="small" @click="load">{{ t('common.refresh') }}</SButton>
      </div>

      <div style="height:62vh;overflow:auto">
        <!-- Global MCPs tab -->
        <template v-if="activeTab !== t('agents.mcp_exclusive_tab')">
          <div class="picker-toolbar">
            <SCheckCard v-model:checked="useAllMcp" class="picker-use-all">{{ t('agents.use_all') }}</SCheckCard>
            <SInput v-model:value="mcpSearch" :placeholder="t('mcp.search_placeholder')" size="small" style="flex:1" />
            <SButton type="primary" size="small" :disabled="!globalsChanged" @click="saveGlobals">{{ t('common.save') }}</SButton>
            <span v-if="globalsChanged" class="picker-unsaved">{{ t('common.unsaved_changes') }}</span>
          </div>
          <div v-if="useAllMcp" class="picker-hint">{{ t('agents.mcp_exclude_hint') }}</div>
          <SEntityTable
            :columns="globalColumns"
            :rows="filteredGlobalMcps"
            row-key="id"
            :empty-text="globalEmptyText"
            :row-class-name="globalRowClass"
          >
            <template #select="{ row }">
              <input
                type="checkbox"
                :checked="isEnabled(row.id)"
                @change="toggleEnabled(row.id, ($event.target as HTMLInputElement).checked)"
              />
            </template>
            <template #name="{ row }">
              <div class="name-cell">
                <span :style="`flex-shrink:0;font-size:10px;padding:1px 6px;border-radius:8px;font-weight:600;${sourceBadgeStyle(row.source)}`">{{ row.source }}</span>
                <span style="font-family:var(--sui-font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ row.name }}</span>
              </div>
            </template>
            <template #description="{ row }">
              <span style="color:var(--sui-fg-muted);font-size:var(--sui-fs-sm)">{{ row.description || '-' }}</span>
            </template>
            <template #ops="{ row }">
              <div class="ops-cell">
                <SButton
                  type="outline"
                  size="small"
                  :disabled="!isEnabled(row.id)"
                  @click="openParams(row.id)"
                >
                  {{ t('agents.mcp_params') }}<span v-if="paramsCount(row.id) > 0" class="params-badge">{{ paramsCount(row.id) }}</span>
                </SButton>
                <SButton type="outline" size="small" @click="viewGlobalTools(row.id)">{{ t('common.view') }}</SButton>
              </div>
            </template>
          </SEntityTable>
        </template>

        <!-- Private servers tab -->
        <template v-else>
          <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
            <SButton type="primary" size="small" @click="openAdd">{{ t('mcp.add') }}</SButton>
          </div>
          <SEntityTable
            :columns="exclusiveColumns"
            :rows="serversList"
            row-key="id"
            :empty-text="t('mcp.no_exclusive')"
          >
            <template #name="{ row }">
              <span style="font-family:var(--sui-font-mono)">{{ row.name || row.id }}</span>
            </template>
            <template #description="{ row }">
              <span style="color:var(--sui-fg-muted);font-size:var(--sui-fs-sm)">{{ row.description || '—' }}</span>
            </template>
            <template #address="{ row }">
              <span style="color:var(--sui-fg-disabled);font-size:var(--sui-fs-sm)">{{ serverAddr(row) }}</span>
            </template>
            <template #ops="{ row }">
              <div class="ops-cell">
                <SButton v-if="row.oauth" type="outline" size="small" @click="authorize(row.id)">{{ t(row.oauthAuthorized ? 'mcp.oauth_renew' : 'mcp.oauth_authorize') }}</SButton>
                <SButton type="outline" size="small" @click="viewTools(row.id)">{{ t('common.view') }}</SButton>
                <SButton type="outline" size="small" @click="openEdit(row.id)">{{ t('common.edit') }}</SButton>
                <SButton type="error" size="small" @click="remove(row.id)">{{ t('common.delete') }}</SButton>
              </div>
            </template>
          </SEntityTable>
        </template>
      </div>
    </SModal>

    <!-- ── MCP Edit sub-modal ─────────────────────────────────── -->
    <SModal v-model:show="showModal" :title="editingName ? t('mcp.edit_title') : t('mcp.add_title')" width="md" nested>
      <SFormItem :label="t('common.name') + ' *'">
        <SInput v-model:value="form.name" :placeholder="t('mcp.name_placeholder')" />
      </SFormItem>
      <SFormItem :label="t('mcp.transport_type') + ' *'">
        <SSelect v-model:value="form.type" :options="[
          { value: McpTransport.Http, label: t('mcp.transport_http') },
          { value: McpTransport.Sse, label: t('mcp.transport_sse') },
          { value: McpTransport.Stdio, label: t('mcp.transport_stdio') },
        ]" />
      </SFormItem>
      <template v-if="form.type === McpTransport.Http || form.type === McpTransport.Sse">
        <SFormItem :label="t('mcp.url_label') + ' *'">
          <SInput v-model:value="form.url" placeholder="http://example.com/mcp" />
        </SFormItem>
        <SFormItem v-if="form.type === McpTransport.Http" :label="t('mcp.oauth_authentication')">
          <label><input v-model="form.oauth" type="checkbox" /> OAuth</label>
        </SFormItem>
        <SFormSection :title="t('mcp.headers_section')">
          <div v-for="(row, i) in headerRows" :key="i" style="display:flex;gap:8px;margin-bottom:6px">
            <SInput v-model:value="row.key" :placeholder="t('common.key')" size="small" style="flex:1" />
            <SInput v-model:value="row.value" :placeholder="t('common.value')" size="small" style="flex:2" />
            <SButton type="error" size="small" @click="headerRows.splice(i,1)">×</SButton>
          </div>
          <SButton type="outline" size="small" @click="headerRows.push({key:'',value:''})">{{ t('mcp.add_header') }}</SButton>
        </SFormSection>
      </template>
      <template v-else>
        <SFormItem :label="t('mcp.command_label') + ' *'">
          <SInput v-model:value="form.command" :placeholder="t('mcp.command_placeholder')" />
        </SFormItem>
        <SFormSection :title="t('mcp.args_section')">
          <div v-for="(_arg, i) in argsList" :key="i" style="display:flex;gap:8px;margin-bottom:6px">
            <SInput v-model:value="argsList[i]" :placeholder="t('mcp.arg_placeholder')" size="small" style="flex:1" />
            <SButton type="error" size="small" @click="argsList.splice(i,1)">×</SButton>
          </div>
          <SButton type="outline" size="small" @click="argsList.push('')">{{ t('mcp.add_arg') }}</SButton>
        </SFormSection>
        <SFormSection :title="t('mcp.env_section')">
          <div v-for="(row, i) in envRows" :key="i" style="display:flex;gap:8px;margin-bottom:6px">
            <SInput v-model:value="row.key" :placeholder="t('common.key')" size="small" style="flex:1" />
            <SInput v-model:value="row.value" :placeholder="t('common.value')" size="small" style="flex:2" />
            <SButton type="error" size="small" @click="envRows.splice(i,1)">×</SButton>
          </div>
          <SButton type="outline" size="small" @click="envRows.push({key:'',value:''})">{{ t('mcp.add_env') }}</SButton>
        </SFormSection>
        <SFormItem :label="t('mcp.cwd_label')">
          <SInput v-model:value="form.cwd" :placeholder="t('mcp.cwd_placeholder')" />
        </SFormItem>
      </template>
      <SFormItem :label="t('common.description')">
        <SInput v-model:value="form.description" :placeholder="t('mcp.description_placeholder')" />
      </SFormItem>
      <SFormSection :title="t('mcp.advanced_settings')">
        <SFormItem :label="t('mcp.tool_timeout')">
          <SInput v-model:value="form.toolTimeout" type="number" :placeholder="t('mcp.timeout_placeholder')" />
        </SFormItem>
      </SFormSection>

      <template #footer>
        <SButton type="outline" @click="showModal = false">{{ t('common.cancel') }}</SButton>
        <SButton type="primary" @click="save">{{ t('common.save') }}</SButton>
      </template>
    </SModal>

    <!-- ── Params sub-modal (K/V like env) ─────────────────────── -->
    <SModal v-model:show="showParamsModal" :title="t('agents.mcp_params_title', { name: paramsEditingId })" width="md" nested>
      <div style="font-size:var(--sui-fs-sm);color:var(--sui-fg-muted);margin-bottom:var(--sui-sp-3)">
        {{ t('agents.mcp_params_hint') }}
      </div>
      <div v-for="(row, i) in paramsRows" :key="i" style="display:flex;gap:8px;margin-bottom:6px">
        <SInput v-model:value="row.key" :placeholder="t('common.key')" size="small" style="flex:1" />
        <SInput v-model:value="row.value" :placeholder="t('common.value')" size="small" style="flex:2" />
        <SButton type="error" size="small" @click="paramsRows.splice(i,1)">×</SButton>
      </div>
      <SButton type="outline" size="small" @click="paramsRows.push({key:'',value:''})">{{ t('agents.mcp_params_add') }}</SButton>

      <template #footer>
        <SButton type="outline" @click="showParamsModal = false">{{ t('common.cancel') }}</SButton>
        <SButton type="primary" @click="saveParams">{{ t('common.confirm') }}</SButton>
      </template>
    </SModal>

    <McpOAuthModal v-model:show="showOAuth" :endpoint="`${apiBase()}/${encodeURIComponent(oauthId)}`" @check="checkOAuth" />
    <McpToolsModal
      :visible="showToolsModal"
      :title="toolsTitle"
      :tools="toolsList"
      :loading="toolsLoading"
      :auto-approved-tools="getAgentAutoApproveTools()"
      :all-approved="allToolsApproved"
      @update:visible="showToolsModal = $event"
      @toggle-auto-approve="toggleAutoApprove"
      @approve-all="approveAll"
      @revoke-all="revokeAll"
    />
  </template>
</template>

<style scoped>
.modal-toolbar {
  display: flex;
  align-items: center;
  gap: var(--sui-sp-3);
  padding-bottom: var(--sui-sp-3);
  margin-bottom: var(--sui-sp-3);
  border-bottom: 1px solid var(--sui-border);
}
.picker-toolbar {
  display: flex;
  align-items: center;
  gap: var(--sui-sp-3);
  margin-bottom: var(--sui-sp-4);
}
.picker-use-all {
  flex-shrink: 0;
  white-space: nowrap;
}
.picker-unsaved {
  font-size: var(--sui-fs-sm);
  color: var(--sui-warning);
  white-space: nowrap;
}
.picker-hint {
  font-size: var(--sui-fs-sm);
  color: var(--sui-fg-muted);
  margin: -8px 0 var(--sui-sp-3);
}
:deep(tr.is-checked > td) { background: var(--sui-bg-subtle); }
:deep(input[type="checkbox"]) { cursor: pointer; width: 14px; height: 14px; }
.name-cell {
  display: flex;
  align-items: center;
  gap: var(--sui-sp-3);
  min-width: 0;
}
.params-badge {
  display: inline-block;
  margin-left: 4px;
  padding: 0 5px;
  font-size: 10px;
  font-weight: 600;
  border-radius: 8px;
  background: var(--sui-bg-subtle);
  color: var(--sui-fg-muted);
}
</style>
