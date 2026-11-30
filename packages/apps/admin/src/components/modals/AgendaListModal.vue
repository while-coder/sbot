<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { SModal } from '@qingfeng346/ui-kit'
import AgendaBoard from '@/components/AgendaBoard.vue'
import AgendaFiresModal from '@/components/modals/AgendaFiresModal.vue'
import { useAgendas, type AgendaRow } from '@/composables/useAgendas'

const { t } = useI18n()
const visible = ref(false)
const agendaId = ref('')
const sessionLabel = ref('')
const firesModal = ref<InstanceType<typeof AgendaFiresModal> | null>(null)
const title = computed(() => sessionLabel.value ? `${t('agenda.title')} · ${sessionLabel.value}` : t('agenda.title'))
const { agendas, loading, statusFilter, pendingCount, dueCount, cancelledCount, activeCount, load, save, act } =
  useAgendas(() => agendaId.value)

function viewFires(row: AgendaRow): void {
  void firesModal.value?.openForItem(row)
}

async function openByAgendaId(id: string | null | undefined, label?: string): Promise<void> {
  agendaId.value = id ?? ''
  sessionLabel.value = label || agendaId.value
  visible.value = true
  await load()
}

watch(statusFilter, () => {
  if (visible.value) void load()
})

defineExpose({ openByAgendaId })
</script>

<template>
  <SModal v-model:show="visible" :title="title" width="xl">
    <AgendaBoard
      v-model:status-filter="statusFilter"
      :items="agendas"
      :loading="loading"
      :pending-count="pendingCount"
      :due-count="dueCount"
      :cancelled-count="cancelledCount"
      :active-count="activeCount"
      :agenda-id="agendaId"
      :save="save"
      :show-profile="false"
      compact
      @refresh="load"
      @action="act"
      @view-fires="viewFires"
    />
    <AgendaFiresModal ref="firesModal" />
  </SModal>
</template>
