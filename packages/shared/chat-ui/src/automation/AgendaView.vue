<script setup lang="ts">
import { onMounted, ref } from 'vue'
import AgendaBoard from './AgendaBoard.vue'
import AgendaFiresModal from './AgendaFiresModal.vue'
import { useAgendas, type AgendaRow } from './useAgendas'

const props = defineProps<{ agendaId: string }>()
const firesModal = ref<InstanceType<typeof AgendaFiresModal> | null>(null)
const { agendas, loading, load, save, act } = useAgendas(() => props.agendaId)

function viewFires(row: AgendaRow): void {
  void firesModal.value?.openForItem(row)
}

onMounted(load)
</script>

<template>
  <AgendaBoard
    :items="agendas"
    :loading="loading"
    :agenda-id="agendaId"
    :save="save"
    @refresh="load"
    @action="act"
    @view-fires="viewFires"
  >
    <template v-if="$slots.heading" #heading><slot name="heading" /></template>
  </AgendaBoard>
  <AgendaFiresModal ref="firesModal" />
</template>
