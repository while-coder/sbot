<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { SModal } from '@qingfeng346/ui-kit'
import MemoryView from '@sbot/chat-ui/automation/MemoryView.vue'
import { store } from '@/shared/store'

const { t } = useI18n()
const visible = ref(false)
const memoryId = ref('')
const label = ref('')
const title = computed(() => {
  const profiles = store.settings.memoryProfiles as Record<string, { name?: string }> | undefined
  const name = label.value || profiles?.[memoryId.value]?.name || memoryId.value
  return t('memory_profiles.viewer_title', { name })
})

function openByMemoryId(id: string | null | undefined, name?: string): void {
  memoryId.value = id ?? ''
  label.value = name || ''
  visible.value = true
}

defineExpose({ openByMemoryId })
</script>

<template>
  <SModal v-model:show="visible" :title="title" width="xl">
    <MemoryView v-if="visible && memoryId" :key="memoryId" :memory-id="memoryId" />
  </SModal>
</template>
