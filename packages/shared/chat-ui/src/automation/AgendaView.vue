<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { SBadge, SButton, STab, STabs } from '@qingfeng346/ui-kit'
import AgendaBoard from './AgendaBoard.vue'
import AgendaFiresModal from './AgendaFiresModal.vue'
import { useAutomationApi } from './api'
import { useAgendas, type AgendaRow } from './useAgendas'

interface AgendaJob {
  id: number
  channelSessionId: number
  messageCount: number
  status: 'pending' | 'failed'
  attemptCount: number
  errorMessage: string | null
  createdAt: number
  updatedAt: number
}

const props = defineProps<{ agendaId: string }>()
const { t } = useI18n()
const apiFetch = useAutomationApi()
const tab = ref<'tasks' | 'jobs'>('tasks')
const firesModal = ref<InstanceType<typeof AgendaFiresModal> | null>(null)
const { agendas, loading, load, save, act } = useAgendas(() => props.agendaId)
const jobs = ref<AgendaJob[]>([])
const jobsLoading = ref(false)
const jobsError = ref('')
const jobVariants = { pending: 'warning', failed: 'error' } as const

function viewFires(row: AgendaRow): void {
  void firesModal.value?.openForItem(row)
}

async function loadJobs(): Promise<void> {
  if (!props.agendaId || jobsLoading.value) return
  jobsLoading.value = true
  jobsError.value = ''
  try {
    const query = new URLSearchParams({ agendaId: props.agendaId })
    const response = await apiFetch(`/api/agendas/jobs?${query}`)
    jobs.value = response.data.jobs
  } catch (error) {
    jobsError.value = (error as Error).message
  } finally {
    jobsLoading.value = false
  }
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

onMounted(load)
watch(tab, value => {
  if (value === 'jobs') void loadJobs()
  else void load()
})
</script>

<template>
  <div class="agenda-view">
    <slot name="heading" />
    <STabs v-model:value="tab">
      <STab name="tasks" :tab="t('agenda.title')" />
      <STab name="jobs" :tab="t('agenda.viewer_jobs')" />
    </STabs>

    <AgendaBoard
      v-if="tab === 'tasks'"
      :items="agendas"
      :loading="loading"
      :agenda-id="agendaId"
      :save="save"
      @refresh="load"
      @action="act"
      @view-fires="viewFires"
    />
    <div v-else class="agenda-jobs" :aria-busy="jobsLoading">
      <div class="agenda-jobs-toolbar">
        <SButton type="outline" size="small" :loading="jobsLoading" @click="loadJobs">{{ t('common.refresh') }}</SButton>
      </div>
      <p v-if="jobsLoading" class="agenda-jobs-state">{{ t('common.loading') }}</p>
      <p v-else-if="jobsError" class="agenda-jobs-state" role="alert">{{ jobsError }}</p>
      <p v-else-if="jobs.length === 0" class="agenda-jobs-state">{{ t('agenda.no_jobs') }}</p>
      <template v-else>
        <article v-for="job in jobs" :key="job.id" class="agenda-job">
          <div class="agenda-job-head">
            <strong>#{{ job.id }}</strong>
            <SBadge :variant="jobVariants[job.status]" size="medium">{{ t(`agenda.job_status_${job.status}`) }}</SBadge>
          </div>
          <dl class="agenda-job-details">
            <dt>{{ t('agenda.job_session') }}</dt><dd>{{ job.channelSessionId || '–' }}</dd>
            <dt>{{ t('agenda.job_message_count') }}</dt><dd>{{ job.messageCount }}</dd>
            <dt>{{ t('agenda.job_attempt_count') }}</dt><dd>{{ job.attemptCount }}</dd>
            <dt>{{ t('agenda.created_at') }}</dt><dd>{{ formatTime(job.createdAt) }}</dd>
            <dt>{{ t('agenda.updated_at') }}</dt><dd>{{ formatTime(job.updatedAt) }}</dd>
            <template v-if="job.errorMessage">
              <dt>{{ t('agenda.job_error') }}</dt><dd>{{ job.errorMessage }}</dd>
            </template>
          </dl>
        </article>
      </template>
    </div>
  </div>
  <AgendaFiresModal ref="firesModal" />
</template>

<style scoped>
.agenda-view, .agenda-jobs {
  display: flex;
  flex-direction: column;
  gap: var(--sui-sp-3);
  min-width: 0;
}

.agenda-jobs-toolbar, .agenda-job-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sui-sp-2);
}

.agenda-jobs-toolbar { justify-content: flex-end; }

.agenda-jobs-state {
  margin: 0;
  padding: var(--sui-sp-4);
  text-align: center;
  color: var(--sui-fg-muted);
  overflow-wrap: anywhere;
}

.agenda-job {
  border: 1px solid var(--sui-border-subtle);
  border-radius: var(--sui-radius-sm);
  padding: var(--sui-sp-3);
}

.agenda-job-details {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--sui-sp-2);
  margin: var(--sui-sp-3) 0 0;
  font-size: var(--sui-fs-sm);
}

.agenda-job-details dt { color: var(--sui-fg-muted); }
.agenda-job-details dd { margin: 0; overflow-wrap: anywhere; }
</style>
