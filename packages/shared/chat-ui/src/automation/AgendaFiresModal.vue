<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { SBadge, SModal, toast } from '@qingfeng346/ui-kit'
import { useAutomationApi } from './api'
import type { AgendaRow, AgendaTriggerFire } from './useAgendas'

const { t } = useI18n()
const apiFetch = useAutomationApi()

const visible = ref(false)
const loading = ref(false)
const fires = ref<AgendaTriggerFire[]>([])
const targetId = ref<number | null>(null)
const title = computed(() => targetId.value == null
  ? t('agenda.fires_title_plain')
  : t('agenda.fires_item_title', { id: targetId.value }))

function actionLabel(action: AgendaTriggerFire['action']): string { return t(`agenda.action_${action}`) }

function formatTime(ts: number | null | undefined): string {
  if (!ts) return t('agenda.no_time')
  return new Date(ts).toLocaleString()
}

async function fetchFires(url: string) {
  fires.value = []
  visible.value = true
  loading.value = true
  try {
    const res = await apiFetch(url)
    fires.value = res.data || []
  } catch (e: any) {
    toast.show('error', e.message)
  } finally {
    loading.value = false
  }
}

async function openForItem(row: AgendaRow) {
  targetId.value = row.id
  await fetchFires(`/api/agendas/${row.id}/fires?agendaId=${encodeURIComponent(row.agendaId)}`)
}

defineExpose({ openForItem })
</script>

<template>
  <SModal
    v-model:show="visible"
    :title="title"
    width="lg"
  >
    <div v-if="loading" class="fires-empty">{{ t('common.loading') }}</div>
    <div v-else-if="fires.length === 0" class="fires-empty">{{ t('agenda.fires_empty') }}</div>
    <ul v-else class="fires-list">
      <li v-for="fire in fires" :key="fire.id" class="fires-row">
        <div class="fires-head">
          <span class="fires-time">{{ formatTime(fire.firedAt) }}</span>
          <SBadge :variant="fire.delivered ? 'success' : 'error'" size="small">
            {{ fire.delivered ? t('agenda.fires_delivered') : t('agenda.fires_failed') }}
          </SBadge>
          <SBadge variant="info" size="small">{{ actionLabel(fire.action) }}</SBadge>
          <span
            v-if="fire.scheduledAt && fire.scheduledAt !== fire.firedAt"
            class="fires-scheduled"
            :title="t('agenda.fires_scheduled')"
          >📅 {{ formatTime(fire.scheduledAt) }}</span>
        </div>
        <pre v-if="fire.message" class="fires-msg">{{ fire.message }}</pre>
      </li>
    </ul>
  </SModal>
</template>

<style scoped>
.fires-empty {
  padding: var(--sui-sp-5) 0;
  text-align: center;
  color: var(--sui-fg-muted);
  font-size: var(--sui-fs-sm);
}
.fires-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sui-sp-2);
}
.fires-row {
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-sm);
  padding: var(--sui-sp-2) var(--sui-sp-3);
  background: var(--sui-bg-soft);
}
.fires-head {
  display: flex;
  align-items: center;
  gap: var(--sui-sp-2);
  flex-wrap: wrap;
}
.fires-time {
  font-family: var(--sui-font-mono);
  font-size: var(--sui-fs-sm);
  color: var(--sui-fg);
}
.fires-scheduled {
  font-family: var(--sui-font-mono);
  font-size: var(--sui-fs-xs);
  color: var(--sui-fg-muted);
}
.fires-msg {
  margin: var(--sui-sp-2) 0 0;
  padding: var(--sui-sp-2) var(--sui-sp-3);
  background: var(--sui-bg);
  border-radius: var(--sui-radius-sm);
  color: var(--sui-fg-secondary);
  font-size: var(--sui-fs-xs);
  font-family: var(--sui-font-mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
