<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '@/shared/api'
import { store } from '@/shared/store'
import { settingsManager } from '@/managers/settingsManager'
import { modelManager } from '@/managers/modelManager'
import { toast, confirm } from '@qingfeng346/ui-kit'
import { AgentMode } from '@/shared/types'
import type { AgentConfig, SubAgentRef } from '@/shared/types'
import { SModal, SButton, SInput, STextarea, SSelect, SFormItem, SFormSection, SHint, SCheckCard, STagInput } from '@qingfeng346/ui-kit'

const { t } = useI18n()

const emit = defineEmits<{ saved: [] }>()

const agents      = computed(() => store.settings.agents || {})
const allTagSuggestions = computed(() => {
  const set = new Set<string>()
  for (const a of Object.values(store.settings.agents || {})) {
    const tags = (a as any).tags
    if (Array.isArray(tags)) for (const t of tags) if (t) set.add(t)
  }
  return Array.from(set).sort()
})
const modelOptions = modelManager.options
const isSupportedMode = (type: string) => Object.values(AgentMode).includes(type as AgentMode)
const agentOptions  = computed(() =>
  Object.entries(store.settings.agents || {}).map(([id, a]) => ({ id, label: (a as any).name || id, type: (a as any).type || '' }))
)

// ── Main modal ──
const showModal  = ref(false)
const editingId  = ref<string | null>(null)
const form = ref({
  id: '',
  name: '',
  tags: [] as string[],
  type: AgentMode.Single as string,
  model: '',
  codexModel: '',
  compactModel: '',
  systemPrompt: '',
  autoApproveAllTools: false,
  modelCallTimeout: undefined as number | undefined,
})
const tempSubAgents = ref<SubAgentRef[]>([])
const codexModels = ref<{ id: string; displayName: string }[]>([])
const codexModelsLoading = ref(false)
const codexModelsError = ref(false)
const codexModelOptions = computed(() => {
  const options = [{ value: '', label: t('agents.codex_model_default') }]
  for (const { id, displayName } of codexModels.value) {
    options.push({ value: id, label: displayName === id ? id : `${displayName} (${id})` })
  }
  const current = form.value.codexModel
  if (current && !codexModels.value.some(model => model.id === current)) {
    options.push({ value: current, label: current })
  }
  return options
})

async function loadCodexModels() {
  if (codexModelsLoading.value) return
  codexModelsLoading.value = true
  codexModelsError.value = false
  try {
    const result = await apiFetch('/api/agents/codex/models')
    codexModels.value = result.data
  } catch {
    codexModelsError.value = true
  } finally {
    codexModelsLoading.value = false
  }
}

watch(() => showModal.value && form.value.type === AgentMode.CodexCli, active => {
  if (active) void loadCodexModels()
})

function open(id?: string) {
  if (id) {
    const a = agents.value[id]
    editingId.value = id
    form.value = {
      id: id,
      name: (a as any).name || '',
      tags: Array.isArray((a as any).tags) ? [...(a as any).tags] : [],
      type: a.type || AgentMode.Single,
      model: a.model || '',
      codexModel: typeof a.codexModel === 'string' ? a.codexModel : '',
      compactModel: (a as any).compactModel || '',
      systemPrompt: a.systemPrompt || '',
      autoApproveAllTools: !!(a as any).autoApproveAllTools,
      modelCallTimeout: (a as any).modelCallTimeout ?? undefined,
    }
    tempSubAgents.value = Array.isArray(a.agents) ? [...a.agents] : []
  } else {
    editingId.value = null
    tempSubAgents.value = []
    form.value = {
      id: '', name: '', tags: [], type: AgentMode.Single, model: '', codexModel: '', compactModel: '',
      systemPrompt: '',
      autoApproveAllTools: false, modelCallTimeout: undefined,
    }
  }
  showModal.value = true
}

async function save() {
  if (!editingId.value && !form.value.id.trim()) { toast.show('error', 'ID is required'); return }
  if (!form.value.name.trim()) { toast.show('error', t('common.name_required')); return }
  const { type } = form.value
  if (!isSupportedMode(type)) { toast.show('error', t('agents.unsupported_mode')); return }
  if (type !== AgentMode.CodexCli && !form.value.model) { toast.show('error', t('agents.error_model')); return }
  if (type === AgentMode.ReAct && tempSubAgents.value.length === 0) {
    toast.show('error', t('agents.error_sub_agents')); return
  }
  try {
    const config: AgentConfig = { type }
    if (type === AgentMode.CodexCli) {
      config.codexModel = form.value.codexModel.trim() || undefined
    } else {
      config.model = form.value.model
      if (form.value.systemPrompt) config.systemPrompt = form.value.systemPrompt
      if (form.value.autoApproveAllTools) config.autoApproveAllTools = true
      if (form.value.compactModel) config.compactModel = form.value.compactModel
      if (form.value.modelCallTimeout != null && form.value.modelCallTimeout > 0) config.modelCallTimeout = form.value.modelCallTimeout
    }
    if (type === AgentMode.ReAct) {
      config.agents = tempSubAgents.value
    }
    // 后端会整体替换 agent.json，自动带回本表单未管理的字段，避免新增字段时遗漏。
    // 当前表单管理的字段不能带回旧值，否则用户清空字段后无法保存；模式不支持的字段同样不保留。
    const existing = (editingId.value ? agents.value[editingId.value] : null) as any
    const managedFields = new Set([...Object.keys(form.value), 'agents'])
    const toolFields = ['mcp', 'mcpExclude', 'mcpParams', 'skills', 'skillsExclude', 'autoApproveTools']
    for (const [key, value] of Object.entries(existing || {})) {
      if (type === AgentMode.CodexCli && toolFields.includes(key)) continue
      if (!managedFields.has(key) && (isSupportedMode(existing.type || AgentMode.Single) || toolFields.includes(key))) {
        (config as any)[key] = value
      }
    }

    if (form.value.name.trim()) (config as any).name = form.value.name.trim()
    if (form.value.tags.length > 0) (config as any).tags = [...form.value.tags]
    const id = editingId.value
    if (id) {
      await apiFetch(`/api/agents/${encodeURIComponent(id)}`, 'PUT', config)
    } else {
      if (form.value.id.trim()) (config as any).id = form.value.id.trim()
      await apiFetch('/api/agents', 'POST', config)
    }
    await settingsManager.refresh()
    toast.show('success', t('common.saved'))
    showModal.value = false
    emit('saved')
  } catch (e: any) {
    toast.show('error', e.message)
  }
}

// ── Sub-agent modal ──
const showSubModal   = ref(false)
const subModalTitle  = ref('')
const editingSubIdx  = ref(-1)
const subForm        = ref({ id: '', desc: '' })
const subAgentExclude = ref('')

function addSubAgent() {
  editingSubIdx.value   = -1
  subModalTitle.value   = t('agents.add_sub_title')
  subAgentExclude.value = form.value.id
  subForm.value         = { id: '', desc: '' }
  showSubModal.value    = true
}

function editSubAgent(idx: number) {
  editingSubIdx.value   = idx
  subModalTitle.value   = t('agents.edit_sub_title')
  subAgentExclude.value = form.value.id
  subForm.value         = { ...tempSubAgents.value[idx] }
  showSubModal.value    = true
}

function saveSubAgent() {
  if (!subForm.value.id)             { toast.show('error', t('agents.error_agent')); return }
  if (!subForm.value.desc.trim())    { toast.show('error', t('agents.error_desc')); return }
  const ref: SubAgentRef = { id: subForm.value.id, desc: subForm.value.desc.trim() }
  if (editingSubIdx.value >= 0) {
    tempSubAgents.value[editingSubIdx.value] = ref
  } else {
    tempSubAgents.value.push(ref)
  }
  showSubModal.value = false
  toast.show('success', t('agents.sub_updated'))
}

// 由 LLM 根据目标 agent 的 systemPrompt/tools/skills 生成 desc，填回输入框供用户确认/编辑
const generatingDesc = ref(false)
async function generateDesc() {
  if (!subForm.value.id) { toast.show('error', t('agents.error_agent')); return }
  generatingDesc.value = true
  try {
    // 传入编排者（当前正在编辑的 ReAct agent）选定的 model：用同一模型生成描述更贴合编排者的路由判断
    const res = await apiFetch(`/api/agents/${encodeURIComponent(subForm.value.id)}/generate-desc`, 'POST', { model: form.value.model || undefined })
    const desc = (res.data?.desc || '').trim()
    if (desc) subForm.value.desc = desc
    else toast.show('error', t('agents.gen_desc_empty'))
  } catch (e: any) {
    toast.show('error', e.message)
  } finally {
    generatingDesc.value = false
  }
}

async function deleteSubAgent(idx: number) {
  if (!await confirm.show({ title: t('agents.confirm_delete_sub'), error: true , content: ''})) return
  tempSubAgents.value.splice(idx, 1)
  toast.show('success', t('agents.sub_deleted'))
}

function subAgentSelectOptions() {
  return agentOptions.value.filter(a => a.id !== subAgentExclude.value && isSupportedMode(a.type || AgentMode.Single))
}

defineExpose({ open })
</script>

<template>
  <!-- Agent Modal -->
  <SModal v-model:show="showModal" :title="editingId ? t('agents.edit_title') : t('agents.add_title')" width="lg">
    <SFormItem v-if="!editingId" label="ID *" :hint="t('agents.id_hint')">
      <SInput v-model:value="form.id" placeholder="ID" />
    </SFormItem>
    <SFormItem :label="t('agents.name') + ' *'">
      <SInput v-model:value="form.name" :placeholder="t('agents.name_placeholder')" />
    </SFormItem>
    <SFormItem :label="t('agents.tags')" :hint="t('agents.tags_hint')">
      <STagInput
        v-model:value="form.tags"
        :placeholder="t('agents.tags_placeholder')"
        :suggestions="allTagSuggestions"
        @invalid="(reason) => reason === 'duplicate' ? toast.show('success', t('agents.tags_duplicate')) : null"
      />
    </SFormItem>
    <SFormItem :label="t('common.type') + ' *'" :hint="!isSupportedMode(form.type) ? t('agents.unsupported_mode') : undefined">
      <SSelect v-model:value="form.type" :options="[
        { value: AgentMode.Single, label: t('agents.type_single') },
        { value: AgentMode.ReAct, label: t('agents.type_react') },
        { value: AgentMode.CodexCli, label: t('agents.type_codex_cli') },
      ]" />
    </SFormItem>

    <template v-if="form.type === AgentMode.CodexCli">
      <SHint>{{ t('agents.codex_cli_hint') }}</SHint>
      <SFormItem :label="t('agents.model_col')" :hint="codexModelsLoading ? t('common.loading') : undefined">
        <SSelect v-model:value="form.codexModel" :options="codexModelOptions" :disabled="codexModelsLoading" />
      </SFormItem>
      <template v-if="codexModelsError">
        <SHint>{{ t('agents.codex_models_error') }}</SHint>
        <SButton type="outline" size="small" @click="loadCodexModels">{{ t('agents.codex_models_retry') }}</SButton>
      </template>
    </template>
    <template v-else>
    <!-- 系统提示词 -->
    <SFormItem :label="t('agents.system_prompt')">
      <STextarea v-model:value="form.systemPrompt" :rows="3" :placeholder="t('agents.system_prompt_placeholder')" />
    </SFormItem>

    <!-- Model -->
    <SFormItem :label="t('agents.model_col') + ' *'">
      <SSelect v-model:value="form.model" :options="[{ value: '', label: t('common.select_placeholder') }, ...modelOptions.map(m => ({ value: m.id, label: m.label }))]" />
    </SFormItem>

    <!-- Compact Model -->
    <SFormItem
      :label="t('agents.compact_model')"
      :hint="t('agents.compact_model_hint')"
    >
      <SSelect v-model:value="form.compactModel" :options="[{ value: '', label: t('agents.compact_model_placeholder') }, ...modelOptions.map(m => ({ value: m.id, label: m.label }))]" />
    </SFormItem>

    <!-- autoApproveAllTools -->
    <SFormItem>
      <SCheckCard v-model:checked="form.autoApproveAllTools">{{ t('agents.auto_approve_all_tools') }}</SCheckCard>
    </SFormItem>

    <!-- modelCallTimeout -->
    <SFormItem
      :label="t('agents.model_call_timeout')"
    >
      <SInput v-model:value.number="form.modelCallTimeout" type="number" :placeholder="t('agents.model_call_timeout_placeholder')" />
    </SFormItem>
    </template>

    <!-- ReAct fields -->
    <template v-if="form.type === AgentMode.ReAct">
      <SFormSection>
        <template #title>
          <span>{{ t('agents.sub_agents') }}</span>
          <SButton type="outline" size="small" @click="addSubAgent">{{ t('agents.add_sub') }}</SButton>
        </template>
        <div v-for="(ref, i) in tempSubAgents" :key="i" class="sub-agent-item">
          <div class="sub-agent-item-header">
            <div style="display:flex;align-items:center;gap:8px;min-width:0">
              <span class="sub-agent-item-name">{{ (agents[ref.id] as any)?.name || ref.id }}</span>
            </div>
            <div class="ops-cell">
              <SButton type="outline" size="small" @click="editSubAgent(i)">{{ t('common.edit') }}</SButton>
              <SButton type="error" size="small" @click="deleteSubAgent(i)">{{ t('common.delete') }}</SButton>
            </div>
          </div>
          <div class="sub-agent-item-desc">{{ ref.desc }}</div>
        </div>
        <SHint v-if="tempSubAgents.length === 0">{{ t('agents.no_sub') }}</SHint>
      </SFormSection>
    </template>

    <template #footer>
      <SButton type="outline" @click="showModal = false">{{ t('common.cancel') }}</SButton>
      <SButton type="primary" @click="save">{{ t('common.save') }}</SButton>
    </template>
  </SModal>

  <!-- Sub-agent Modal -->
  <SModal v-model:show="showSubModal" :title="subModalTitle" width="sm" nested>
    <SFormItem :label="t('agents.sub_agent_label') + ' *'">
      <SSelect v-model:value="subForm.id" :options="[{ value: '', label: t('common.select_placeholder') }, ...subAgentSelectOptions().map(a => ({ value: a.id, label: `${a.label} (${a.type})` }))]" />
    </SFormItem>
    <SFormItem :label="t('agents.sub_desc_label') + ' *'">
      <div style="display:flex;justify-content:flex-end;margin-bottom:6px">
        <SButton type="outline" size="small" :disabled="!subForm.id || generatingDesc" @click="generateDesc">
          {{ generatingDesc ? t('agents.generating_desc') : t('agents.generate_desc') }}
        </SButton>
      </div>
      <STextarea v-model:value="subForm.desc" :placeholder="t('agents.sub_desc_placeholder')" :rows="3" resize="vertical" />
    </SFormItem>

    <template #footer>
      <SButton type="outline" @click="showSubModal = false">{{ t('common.cancel') }}</SButton>
      <SButton type="primary" @click="saveSubAgent">{{ t('common.save') }}</SButton>
    </template>
  </SModal>
</template>
