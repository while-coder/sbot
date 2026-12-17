<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { SModal } from '@qingfeng346/ui-kit'
import AgendaView from '@sbot/chat-ui/automation/AgendaView.vue'

const { t } = useI18n()
const visible = ref(false)
const agendaId = ref('')
const label = ref('')
const title = computed(() => label.value ? `${t('agenda.title')} · ${label.value}` : t('agenda.title'))

function openByAgendaId(id: string | null | undefined, name?: string): void {
  agendaId.value = id ?? ''
  label.value = name || agendaId.value
  visible.value = true
}

defineExpose({ openByAgendaId })
</script>

<template>
  <SModal v-model:show="visible" :title="title" width="xl">
    <AgendaView v-if="visible && agendaId" :key="agendaId" :agenda-id="agendaId" />
  </SModal>
</template>
