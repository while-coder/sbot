<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { SButton, SEntityTable, SFormItem, SInput, SModal, SSelect, type EntityTableColumn } from '@qingfeng346/ui-kit'
import AgendaTriggerFields from './AgendaTriggerFields.vue'
import {
  firstNextFire,
  type AgendaAction,
  type AgendaItem,
  type AgendaPriority,
  type AgendaRow,
  type AgendaSchedule,
} from './useAgendas'
import {
  draftToSpec,
  draftToPatch,
  emptyDraft,
  localInputToIso,
  triggerToDraft,
  tsToLocalInput,
  type TriggerDraft,
} from './agendaTriggerDraft'

const props = defineProps<{
  items: AgendaRow[]
  loading: boolean
  agendaId: string
  save: (id: number | undefined, fields: Record<string, unknown>) => Promise<void>
}>()

const emit = defineEmits<{
  (e: 'refresh'): void
  (e: 'action', row: AgendaRow, action: AgendaAction): void
  (e: 'view-fires', row: AgendaRow): void
}>()

const { t } = useI18n()

const columns = computed<EntityTableColumn[]>(() => [
  { key: 'name', label: t('agenda.edit_content'), primary: true, ellipsis: true },
  { key: 'nextFire', label: t('agenda.next_fire_col'), width: '26%', ellipsis: true },
  { key: 'triggerAction', label: t('agenda.trigger_action'), width: '120px', ellipsis: true },
  { key: 'runs', label: t('agenda.trigger_count'), width: '80px', align: 'center' },
  { key: 'ops', label: t('agenda.operations_col'), width: '160px', ops: true },
])

const priorityOptions = computed(() => [
  { value: 'low', label: t('agenda.priority_low') },
  { value: 'normal', label: t('agenda.priority_normal') },
  { value: 'high', label: t('agenda.priority_high') },
])

function rowKey(row: AgendaRow): string { return `${row.agendaId}:${row.id}` }
function sourceLabel(s: AgendaItem['source']): string { return t(`agenda.source_${s}`) }
function scheduleLabel(schedule: AgendaSchedule): string {
  if (schedule.kind === 'absolute') return t('agenda.edit_trigger_at')
  return t(`agenda.trigger_${schedule.kind}`)
}
function triggerActionLabel(trigger: AgendaSchedule): string { return t(`agenda.action_${trigger.action}`) }

function formatTime(ts: number | null | undefined): string {
  if (!ts) return t('agenda.no_time')
  return new Date(ts).toLocaleString()
}

const showEdit = ref(false)
const editingRow = ref<AgendaRow | null>(null)
const saving = ref(false)
const formError = ref('')
const editForm = reactive({ content: '', priority: 'normal' as AgendaPriority, dueAt: '' })
const draft = reactive<TriggerDraft>(emptyDraft())
const scheduleSpec = computed(() => draftToSpec(draft))

function openEdit(row?: AgendaRow): void {
  editingRow.value = row ?? null
  editForm.content = row?.content ?? ''
  editForm.priority = row?.priority ?? 'normal'
  editForm.dueAt = row?.dueAt ? tsToLocalInput(row.dueAt) : ''
  Object.assign(draft, row ? triggerToDraft(row.schedule) : emptyDraft())
  formError.value = ''
  showEdit.value = true
}

async function submitEdit(): Promise<void> {
  const row = editingRow.value
  const content = editForm.content.trim()
  if (!content || !scheduleSpec.value || saving.value) return
  const dueAt = localInputToIso(editForm.dueAt)
  if (editForm.dueAt && !dueAt) {
    formError.value = t('agenda.invalid_due_at')
    return
  }
  const schedule = row ? draftToPatch(triggerToDraft(row.schedule), draft) : scheduleSpec.value
  const fields: Record<string, unknown> = { content, priority: editForm.priority }
  if (schedule && Object.keys(schedule).length > 0) fields.schedule = schedule
  const previousDueAt = row?.dueAt ? tsToLocalInput(row.dueAt) : ''
  if (editForm.dueAt !== previousDueAt) fields.dueAt = dueAt
  formError.value = ''
  saving.value = true
  try {
    await props.save(row?.id, fields)
    showEdit.value = false
  } catch (error) {
    formError.value = (error as Error).message
  } finally {
    saving.value = false
  }
}

function showDueAt(row: AgendaRow): boolean {
  return row.dueAt != null && (row.schedule.kind !== 'absolute' || row.dueAt !== Date.parse(row.schedule.expr))
}

function scheduleExpression(schedule: AgendaSchedule): string {
  if (schedule.kind === 'absolute') return formatTime(Date.parse(schedule.expr))
  const { amount, unit } = triggerToDraft(schedule)
  return `${amount} ${t(`agenda.unit_${unit}`)}`
}
</script>

<template>
  <div class="agenda-board" :aria-busy="loading">
    <div class="agenda-toolbar">
      <div class="agenda-toolbar__summary">
        <slot name="heading" />
        <span class="agenda-result-count">{{ loading ? t('common.loading') : t('agenda.result_count', items.length) }}</span>
      </div>
      <div class="agenda-toolbar__group">
        <SButton type="outline" size="small" :loading="loading" @click="emit('refresh')">{{ t('common.refresh') }}</SButton>
        <SButton v-if="agendaId" type="primary" size="small" @click="openEdit()">{{ t('agenda.create_task') }}</SButton>
      </div>
    </div>

    <SEntityTable
      class="agenda-table"
      :columns="columns"
      :rows="items"
      :row-key="rowKey"
      :loading="loading"
      :loading-text="t('common.loading')"
      :empty-text="t('agenda.empty_tasks')"
      expandable
    >
      <template #name="{ row }">
        <span class="agenda-row-name" :title="row.content">{{ row.content }}</span>
      </template>
      <template #nextFire="{ row }">
        <span class="agenda-row-time" :title="formatTime(firstNextFire(row))">{{ formatTime(firstNextFire(row)) }}</span>
      </template>
      <template #triggerAction="{ row }">
        <span :title="triggerActionLabel(row.schedule)">{{ triggerActionLabel(row.schedule) }}</span>
      </template>
      <template #runs="{ row }">
        <span class="agenda-row-runs">{{ row.schedule.fireCount }} / {{ row.schedule.maxFires || '∞' }}</span>
      </template>
      <template #ops="{ row }">
        <div class="agenda-row-actions">
          <SButton type="outline" size="small" @click="openEdit(row)">{{ t('agenda.edit') }}</SButton>
          <SButton v-if="row.status === 'pending'" type="outline" size="small" @click="emit('action', row, 'cancel')">{{ t('agenda.cancel') }}</SButton>
        </div>
      </template>
      <template #expanded="{ row }">
        <div class="agenda-detail">
          <dl class="agenda-detail__fields">
            <div class="agenda-detail__name">
              <dt>{{ t('agenda.edit_content') }}</dt>
              <dd>{{ row.content }}</dd>
            </div>
            <div>
              <dt>{{ scheduleLabel(row.schedule) }}</dt>
              <dd>{{ scheduleExpression(row.schedule) }}</dd>
            </div>
            <div v-if="row.schedule.window">
              <dt>{{ t('agenda.window_ranges') }}</dt>
              <dd>{{ row.schedule.window.weekdays.map(day => t(`agenda.weekday_${day}`)).join(' · ') }}</dd>
              <dd>{{ row.schedule.window.ranges.map(range => `${range.start}–${range.end}`).join(' / ') }}</dd>
              <dd>{{ row.schedule.window.timeZone }}</dd>
            </div>
            <div v-if="showDueAt(row)">
              <dt>{{ t('agenda.due_col') }}</dt>
              <dd>{{ formatTime(row.dueAt) }}</dd>
            </div>
            <div v-if="row.priority !== 'normal'">
              <dt>{{ t('agenda.priority_col') }}</dt>
              <dd>{{ t(`agenda.priority_${row.priority}`) }}</dd>
            </div>
            <div>
              <dt>{{ t('agenda.trigger_last') }}</dt>
              <dd>{{ formatTime(row.schedule.lastFiredAt) }}</dd>
            </div>
            <div>
              <dt>{{ t('agenda.source_col') }}</dt>
              <dd>{{ sourceLabel(row.source) }} · #{{ row.id }}</dd>
            </div>
            <div>
              <dt>{{ t('agenda.created_at') }}</dt>
              <dd>{{ formatTime(row.createdAt) }}</dd>
            </div>
            <div>
              <dt>{{ t('agenda.updated_at') }}</dt>
              <dd>{{ formatTime(row.updatedAt) }}</dd>
            </div>
          </dl>
          <dl class="agenda-detail__message">
            <dt>{{ triggerActionLabel(row.schedule) }}</dt>
            <dd>{{ row.schedule.message }}</dd>
          </dl>
          <div class="agenda-row-actions">
            <SButton text size="small" @click="emit('action', row, 'fire')">{{ t('agenda.fire_trigger') }}</SButton>
            <SButton text size="small" @click="emit('view-fires', row)">{{ t('agenda.view_fires') }}</SButton>
          </div>
        </div>
      </template>
    </SEntityTable>

    <SModal v-model:show="showEdit" :title="editingRow ? t('agenda.edit_title', { id: editingRow.id }) : t('agenda.create_task')" width="md">
      <SFormItem :label="t('agenda.edit_content') + ' *'">
        <SInput v-model:value="editForm.content" />
      </SFormItem>
      <AgendaTriggerFields
        :draft="draft"
        :agenda-id="editingRow?.agendaId ?? agendaId"
      />
      <SFormItem :label="t('agenda.priority_col')">
        <SSelect v-model:value="editForm.priority" :options="priorityOptions" />
      </SFormItem>
      <SFormItem :label="t('agenda.edit_due_at')" :hint="t('agenda.edit_due_at_hint')">
        <div class="agenda-edit-due">
          <input v-model="editForm.dueAt" type="datetime-local" class="agenda-edit-datetime" :aria-label="t('agenda.edit_due_at')" />
          <SButton v-if="editForm.dueAt" type="outline" size="small" @click="editForm.dueAt = ''">{{ t('agenda.edit_clear_due') }}</SButton>
        </div>
      </SFormItem>
      <p v-if="formError" class="agenda-edit-trigger-error" role="alert">{{ formError }}</p>

      <template #footer>
        <SButton type="outline" :disabled="saving" @click="showEdit = false">{{ t('common.cancel') }}</SButton>
        <SButton type="primary" :loading="saving" :disabled="!editForm.content.trim() || !scheduleSpec" @click="submitEdit">{{ t('common.save') }}</SButton>
      </template>
    </SModal>
  </div>
</template>

<style scoped>
.agenda-board {
  display: grid;
  gap: 16px;
  min-width: 0;
  container-type: inline-size;
}

.agenda-toolbar,
.agenda-toolbar__group,
.agenda-row-actions {
  display: flex;
  align-items: center;
  gap: var(--sui-sp-2);
}

.agenda-toolbar {
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px 16px;
}

.agenda-row-actions { white-space: nowrap; }

.agenda-toolbar__summary {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.agenda-result-count,
.agenda-detail dt {
  font-size: var(--sui-fs-sm);
  color: var(--sui-fg-muted);
}

.agenda-table { overflow-x: auto; }

.agenda-table :deep(.s-entity-table-table) {
  display: table;
  min-width: 580px;
  table-layout: fixed;
}

.agenda-table :deep(.s-entity-table-cards) { display: none; }

.agenda-row-name,
.agenda-row-time {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agenda-row-name { font-weight: 600; }
.agenda-row-time,
.agenda-row-runs { font-variant-numeric: tabular-nums; }
.agenda-row-runs { white-space: nowrap; }

.agenda-detail {
  padding-block: 6px 8px;
}

.agenda-detail__fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 144px), 1fr));
  gap: 10px 16px;
  margin: 0;
}

.agenda-detail__name { grid-column: 1 / -1; }

.agenda-detail dd {
  margin: 3px 0 0;
  overflow-wrap: anywhere;
}

.agenda-detail__message {
  margin: 12px 0 8px;
  padding-top: 10px;
  border-top: 1px solid var(--sui-border);
}

.agenda-detail__message dd { white-space: pre-wrap; }

@container (max-width: 520px) {
  .agenda-table :deep(.s-entity-table-table th),
  .agenda-table :deep(.s-entity-table-table td) {
    padding-inline: 6px;
  }
}

.agenda-edit-due {
  display: flex;
  gap: var(--sui-sp-2);
  align-items: center;
}
.agenda-edit-datetime {
  flex: 1;
  height: 32px;
  padding: 0 var(--sui-sp-3);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-sm);
  background: var(--sui-bg);
  color: var(--sui-fg);
  font-size: var(--sui-fs-sm);
  font-family: inherit;
  outline: none;
  color-scheme: light dark;
}
.agenda-edit-datetime:focus {
  border-color: var(--sui-primary);
}
.agenda-edit-trigger-error {
  margin: var(--sui-sp-2) 0 0;
  color: var(--sui-error);
  font-size: var(--sui-fs-sm);
}

</style>
