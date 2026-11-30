<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { SBadge, SButton, SEntityList, SFormItem, SInput, SModal, SSelect } from '@qingfeng346/ui-kit'
import AgendaTriggerFields from '@/components/AgendaTriggerFields.vue'
import {
  firstNextFire,
  isOverdue,
  type AgendaItem,
  type AgendaPriority,
  type AgendaRow,
  type AgendaStatus,
  type AgendaStatusFilter,
  type AgendaSchedule,
} from '@/composables/useAgendas'
import {
  draftToSpec,
  draftToPatch,
  emptyDraft,
  localInputToIso,
  triggerToDraft,
  tsToLocalInput,
  type TriggerDraft,
} from '@/composables/agendaTriggerDraft'

const props = withDefaults(defineProps<{
  items: AgendaRow[]
  loading: boolean
  pendingCount: number
  dueCount: number
  cancelledCount: number
  activeCount: number
  agendaId: string
  save: (id: number | undefined, fields: Record<string, unknown>) => Promise<void>
  statusFilter: AgendaStatusFilter
  showProfile?: boolean
  compact?: boolean
}>(), {
  showProfile: true,
  compact: false,
})

const emit = defineEmits<{
  (e: 'update:statusFilter', value: AgendaStatusFilter): void
  (e: 'refresh'): void
  (e: 'action', row: AgendaRow, action: 'complete' | 'cancel' | 'pause' | 'resume' | 'remove' | 'fire'): void
  (e: 'view-fires', row: AgendaRow): void
}>()

const { t } = useI18n()

const statusFilterOptions = computed(() => [
  { value: 'pending', label: t('agenda.filter_pending') },
  { value: 'done', label: t('agenda.filter_done') },
  { value: 'cancelled', label: t('agenda.filter_cancelled') },
  { value: 'expired', label: t('agenda.filter_expired') },
  { value: 'all', label: t('agenda.filter_all') },
])
const priorityOptions = computed(() => [
  { value: 'low', label: t('agenda.priority_low') },
  { value: 'normal', label: t('agenda.priority_normal') },
  { value: 'high', label: t('agenda.priority_high') },
])

const visibleCount = computed(() => props.items.length)
const profileCount = computed(() => new Set(props.items.map(row => row.agendaId)).size)

function priorityVariant(p: AgendaPriority): 'error' | 'info' | 'neutral' {
  if (p === 'high') return 'error'
  if (p === 'normal') return 'info'
  return 'neutral'
}

function statusVariant(s: AgendaStatus): 'success' | 'warning' | 'error' | 'neutral' {
  if (s === 'done') return 'success'
  if (s === 'pending') return 'warning'
  if (s === 'expired') return 'error'
  return 'neutral'
}

function priorityLabel(p: AgendaPriority): string { return t(`agenda.priority_${p}`) }
function statusLabel(s: AgendaStatus): string { return t(`agenda.status_${s}`) }
function sourceLabel(s: AgendaItem['source']): string { return t(`agenda.source_${s}`) }
function triggerKindLabel(trigger: AgendaSchedule): string { return t(`agenda.trigger_${trigger.kind}`) }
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

function rowKeyFn(row: AgendaRow): string { return `${row.agendaId}:${row.id}` }

function scheduleExpression(schedule: AgendaSchedule): string {
  if (schedule.kind === 'absolute') return formatTime(Date.parse(schedule.expr))
  if (schedule.kind === 'interval') {
    const { amount, unit } = triggerToDraft(schedule)
    return `${amount} ${t(`agenda.unit_${unit}`)}`
  }
  return schedule.expr
}
</script>

<template>
  <div class="agenda-board" :class="{ 'agenda-board--compact': compact }">
    <section class="agenda-summary" aria-label="Agenda summary">
      <div class="agenda-stat agenda-stat--strong">
        <span class="agenda-stat__label">{{ t('agenda.total_visible') }}</span>
        <span class="agenda-stat__value">{{ visibleCount }}</span>
      </div>
      <div class="agenda-stat">
        <span class="agenda-stat__label">{{ t('agenda.filter_pending') }}</span>
        <span class="agenda-stat__value">{{ pendingCount }}</span>
      </div>
      <div class="agenda-stat" :class="{ 'agenda-stat--danger': dueCount > 0 }">
        <span class="agenda-stat__label">{{ t('agenda.overdue') }}</span>
        <span class="agenda-stat__value">{{ dueCount }}</span>
      </div>
      <button
        type="button"
        class="agenda-stat agenda-stat--clickable"
        :class="{ 'agenda-stat--active': statusFilter === 'cancelled' }"
        :title="t('agenda.cancelled_stat_hint')"
        @click="emit('update:statusFilter', statusFilter === 'cancelled' ? 'pending' : 'cancelled')"
      >
        <span class="agenda-stat__label">{{ t('agenda.filter_cancelled') }}</span>
        <span class="agenda-stat__value">{{ cancelledCount }}</span>
      </button>
      <div v-if="showProfile" class="agenda-stat">
        <span class="agenda-stat__label">{{ t('agenda.active_profiles') }}</span>
        <span class="agenda-stat__value">{{ profileCount }}</span>
      </div>
      <div class="agenda-stat">
        <span class="agenda-stat__label">{{ t('agenda.active_tasks') }}</span>
        <span class="agenda-stat__value">{{ activeCount }}</span>
      </div>
    </section>

    <section class="agenda-controls" aria-label="Agenda controls">
      <div class="agenda-filters">
        <SSelect :value="statusFilter" size="small" class="agenda-status-select" :options="statusFilterOptions" @update:value="v => emit('update:statusFilter', v as AgendaStatusFilter)" />
        <SButton type="outline" size="small" :loading="loading" @click="emit('refresh')">{{ t('common.refresh') }}</SButton>
        <SButton v-if="agendaId" type="primary" size="small" @click="openEdit()">{{ t('agenda.create_task') }}</SButton>
      </div>
    </section>

    <SEntityList
      :items="items"
      :row-key="rowKeyFn"
      expandable
      :loading="loading"
      :loading-text="t('common.loading')"
      :empty-text="t('agenda.empty')"
    >
      <template #title="{ item: row }">
        <span class="agenda-row__id">#{{ row.id }}</span>
        <span
          class="agenda-row__content"
          :class="{ 'agenda-row__content--done': row.status !== 'pending' }"
        >{{ row.content }}</span>
        <SBadge v-if="row.status === 'pending' && !row.schedule.enabled" variant="neutral" size="small">{{ t('agenda.paused') }}</SBadge>
        <SBadge v-else :variant="statusVariant(row.status)" size="small">{{ statusLabel(row.status) }}</SBadge>
        <SBadge v-if="row.priority !== 'normal'" :variant="priorityVariant(row.priority)" size="small">{{ priorityLabel(row.priority) }}</SBadge>
        <SBadge v-if="isOverdue(row)" variant="error" size="small">{{ t('agenda.overdue') }}</SBadge>
      </template>

      <template #aside="{ item: row }">
        <span v-if="firstNextFire(row)" class="agenda-row__next" :title="t('agenda.next_fire_col')">
          ⏰ {{ formatTime(firstNextFire(row)) }}
        </span>
        <span v-else-if="row.dueAt" class="agenda-row__next" :class="{ 'agenda-row__next--overdue': isOverdue(row) }" :title="t('agenda.due_col')">
          ⏳ {{ formatTime(row.dueAt) }}
        </span>
      </template>

      <template #ops="{ item: row }">
        <SButton type="outline" size="small" @click="openEdit(row)">{{ t('agenda.edit') }}</SButton>
        <SButton v-if="row.status === 'pending' && row.schedule.enabled" type="outline" size="small" @click="emit('action', row, 'pause')">{{ t('agenda.pause') }}</SButton>
        <SButton v-else type="outline" size="small" @click="emit('action', row, 'resume')">{{ t('agenda.resume') }}</SButton>
        <SButton v-if="row.status === 'pending'" type="outline" size="small" @click="emit('action', row, 'cancel')">{{ t('agenda.cancel') }}</SButton>
      </template>

      <template #meta="{ item: row }">
        <span v-if="showProfile" class="agenda-meta-chip mono">{{ t('agenda.profile_col') }}: {{ row.agendaId.slice(0, 8) }}</span>
        <span class="agenda-meta-chip">{{ t('agenda.source_col') }}: {{ sourceLabel(row.source) }}</span>
        <span v-if="row.dueAt" class="agenda-meta-chip" :class="{ overdue: isOverdue(row) }">
          {{ t('agenda.due_col') }}: {{ formatTime(row.dueAt) }}
        </span>
      </template>

      <template #expanded="{ item: row }">
        <div class="agenda-expanded">
          <dl class="agenda-detail-grid">
            <div>
              <dt>{{ t('agenda.created_at') }}</dt>
              <dd>{{ formatTime(row.createdAt) }}</dd>
            </div>
            <div>
              <dt>{{ t('agenda.updated_at') }}</dt>
              <dd>{{ formatTime(row.updatedAt) }}</dd>
            </div>
            <div v-if="row.doneAt">
              <dt>{{ t('agenda.done_at') }}</dt>
              <dd>{{ formatTime(row.doneAt) }}</dd>
            </div>
            <div v-if="showProfile">
              <dt>{{ t('agenda.profile_col') }}</dt>
              <dd class="mono">{{ row.agendaId }}</dd>
            </div>
          </dl>

          <section class="agenda-sub-section">
            <div class="agenda-sub-title">
              <h4>{{ t('agenda.schedule_details') }}</h4>
              <SBadge :variant="row.schedule.enabled ? 'success' : 'neutral'" size="small">{{ triggerKindLabel(row.schedule) }}</SBadge>
              <SBadge variant="info" size="small">{{ triggerActionLabel(row.schedule) }}</SBadge>
              <code class="agenda-trigger-expr">{{ scheduleExpression(row.schedule) }}</code>
            </div>
            <dl class="agenda-trigger-grid">
              <div>
                <dt>{{ t('agenda.trigger_next') }}</dt>
                <dd>{{ formatTime(firstNextFire(row)) }}</dd>
              </div>
              <div>
                <dt>{{ t('agenda.trigger_last') }}</dt>
                <dd>{{ formatTime(row.schedule.lastFiredAt) }}</dd>
              </div>
              <div>
                <dt>{{ t('agenda.trigger_count') }}</dt>
                <dd>{{ row.schedule.fireCount }} / {{ row.schedule.maxFires || '∞' }}</dd>
              </div>
              <div class="agenda-trigger-msg">
                <dt>{{ t('agenda.trigger_message') }}</dt>
                <dd class="agenda-task-message">{{ row.schedule.message }}</dd>
              </div>
            </dl>
            <div class="agenda-trigger-ops">
              <SButton type="outline" size="small" @click="emit('action', row, 'fire')">{{ t('agenda.fire_trigger') }}</SButton>
              <SButton type="outline" size="small" @click="emit('view-fires', row)">{{ t('agenda.view_fires') }}</SButton>
              <SButton v-if="row.status === 'pending'" type="outline" size="small" @click="emit('action', row, 'complete')">{{ t('agenda.complete') }}</SButton>
              <SButton type="error" size="small" @click="emit('action', row, 'remove')">{{ t('common.delete') }}</SButton>
            </div>
          </section>
        </div>
      </template>
    </SEntityList>

    <SModal v-model:show="showEdit" :title="editingRow ? t('agenda.edit_title', { id: editingRow.id }) : t('agenda.create_task')" width="md">
      <SFormItem :label="t('agenda.edit_content') + ' *'">
        <SInput v-model:value="editForm.content" />
      </SFormItem>
      <SFormItem :label="t('agenda.priority_col')">
        <SSelect v-model:value="editForm.priority" :options="priorityOptions" />
      </SFormItem>
      <AgendaTriggerFields :draft="draft" :agenda-id="editingRow?.agendaId ?? agendaId" />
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
.agenda-board { min-height: 100%; }

.agenda-summary {
  display: grid;
  grid-template-columns: repeat(6, minmax(110px, 1fr));
  gap: var(--sui-sp-3);
  margin-bottom: var(--sui-sp-4);
}
.agenda-board--compact .agenda-summary { grid-template-columns: repeat(5, minmax(105px, 1fr)); }
.agenda-stat {
  min-width: 0;
  padding: var(--sui-sp-4);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-md);
  background: var(--sui-bg);
  transition: border-color 120ms ease, background 120ms ease;
  text-align: left;
}
.agenda-stat--strong {
  border-color: var(--sui-info);
  background: var(--sui-info-soft);
}
.agenda-stat--strong .agenda-stat__label,
.agenda-stat--strong .agenda-stat__value { color: var(--sui-on-info-soft); }
.agenda-stat--danger {
  border-color: var(--sui-error);
  background: var(--sui-error-soft);
}
.agenda-stat--danger .agenda-stat__label,
.agenda-stat--danger .agenda-stat__value { color: var(--sui-on-error-soft); }
.agenda-stat--clickable {
  cursor: pointer;
  font: inherit;
}
.agenda-stat--clickable:hover { background: var(--sui-bg-hover); }
.agenda-stat--active {
  border-color: var(--sui-primary);
  background: var(--sui-info-soft);
}
.agenda-stat--active .agenda-stat__label,
.agenda-stat--active .agenda-stat__value { color: var(--sui-on-info-soft); }
.agenda-stat__label {
  display: block;
  color: var(--sui-fg-muted);
  font-size: var(--sui-fs-sm);
  white-space: nowrap;
}
.agenda-stat__value {
  display: block;
  margin-top: var(--sui-sp-1);
  font-size: 24px;
  font-weight: 700;
  color: var(--sui-fg);
  line-height: 1.1;
}

.agenda-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sui-sp-3);
  flex-wrap: wrap;
  margin-bottom: var(--sui-sp-4);
}
.agenda-filters {
  display: flex;
  gap: var(--sui-sp-2);
  align-items: center;
  flex-wrap: wrap;
}
.agenda-status-select { width: 150px; }

/* ── Row title / aside / meta ── */
.agenda-row__id {
  font-family: var(--sui-font-mono);
  color: var(--sui-fg-muted);
  font-size: var(--sui-fs-sm);
  flex-shrink: 0;
}
.agenda-row__content {
  font-weight: 600;
  color: var(--sui-fg);
  overflow-wrap: anywhere;
  flex: 1 1 auto;
  min-width: 0;
}
.agenda-row__content--done {
  color: var(--sui-fg-muted);
  text-decoration: line-through;
}
.agenda-row__next {
  font-family: var(--sui-font-mono);
  font-size: var(--sui-fs-xs);
  color: var(--sui-fg-secondary);
  white-space: nowrap;
}
.agenda-row__next--overdue { color: var(--sui-error); font-weight: 600; }

.agenda-meta-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 9px;
  background: var(--sui-bg-hover);
  color: var(--sui-fg-secondary);
  font-size: var(--sui-fs-xs);
  white-space: nowrap;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agenda-meta-chip.mono { font-family: var(--sui-font-mono); }
.agenda-meta-chip.overdue {
  background: var(--sui-error-soft);
  color: var(--sui-on-error-soft);
  font-weight: 600;
}

/* ── Expanded body ── */
.agenda-expanded {
  padding: var(--sui-sp-4) var(--sui-sp-5);
  background: var(--sui-bg-subtle);
  display: flex;
  flex-direction: column;
  gap: var(--sui-sp-4);
}
.agenda-detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--sui-sp-3);
  margin: 0;
}
.agenda-detail-grid div { min-width: 0; }
.agenda-detail-grid dt {
  color: var(--sui-fg-muted);
  font-size: var(--sui-fs-xs);
}
.agenda-detail-grid dd {
  margin: var(--sui-sp-1) 0 0;
  color: var(--sui-fg);
  font-size: var(--sui-fs-sm);
  overflow-wrap: anywhere;
}
.agenda-detail-grid dd.mono { font-family: var(--sui-font-mono); }

.agenda-sub-section {
  background: var(--sui-bg);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-md);
  padding: var(--sui-sp-3) var(--sui-sp-4);
}
.agenda-sub-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sui-sp-2);
  margin-bottom: var(--sui-sp-3);
}
.agenda-sub-title h4 {
  margin: 0;
  color: var(--sui-fg);
  font-size: var(--sui-fs-md);
}
.agenda-trigger-expr {
  font-family: var(--sui-font-mono);
  font-size: var(--sui-fs-sm);
  color: var(--sui-fg-secondary);
  background: var(--sui-bg);
  padding: 1px 6px;
  border-radius: var(--sui-radius-sm);
  overflow-wrap: anywhere;
}
.agenda-trigger-ops {
  margin-top: var(--sui-sp-3);
  display: flex;
  align-items: center;
  gap: var(--sui-sp-2);
  flex-wrap: wrap;
  flex-shrink: 0;
}
.agenda-trigger-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--sui-sp-2) var(--sui-sp-3);
  margin: var(--sui-sp-2) 0 0;
}
.agenda-trigger-grid div { min-width: 0; }
.agenda-trigger-grid dt {
  color: var(--sui-fg-muted);
  font-size: var(--sui-fs-xs);
}
.agenda-trigger-grid dd {
  margin: 0;
  color: var(--sui-fg);
  font-size: var(--sui-fs-sm);
  overflow-wrap: anywhere;
}
.agenda-trigger-msg { grid-column: 1 / -1; }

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

@media (max-width: 1100px) {
  .agenda-summary { grid-template-columns: repeat(3, minmax(120px, 1fr)); }
}
@media (max-width: 700px) {
  .agenda-summary,
  .agenda-board--compact .agenda-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .agenda-meta-chip { max-width: 100%; }
}
.agenda-task-message { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
