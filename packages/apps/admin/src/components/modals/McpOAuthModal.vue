<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { SButton, SModal } from '@qingfeng346/ui-kit'
import { apiFetch } from '@/shared/api'

const props = defineProps<{ endpoint: string }>()
const show = defineModel<boolean>('show', { required: true })
const emit = defineEmits<{ check: [] }>()
const { t } = useI18n()
const url = ref('')
const error = ref('')
const loading = ref(false)

watch(() => [show.value, props.endpoint] as const, async ([open, endpoint], _, onCleanup) => {
  if (!open) return
  let active = true
  onCleanup(() => { active = false })
  loading.value = true
  url.value = ''
  error.value = ''
  try {
    const result = await apiFetch(`${endpoint}/oauth`, 'POST', {})
    if (!result.success || !result.data?.url) throw new Error(result.message || t('mcp.oauth_failed'))
    if (active) url.value = result.data.url
  } catch (e) {
    if (active) error.value = e instanceof Error ? e.message : t('mcp.oauth_failed')
  } finally {
    if (active) loading.value = false
  }
})
</script>

<template>
  <SModal v-model:show="show" :title="t('mcp.oauth_authorize')" width="sm" nested>
    <p v-if="loading" role="status">{{ t('mcp.oauth_preparing') }}</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <template v-else-if="url">
      <p>{{ t('mcp.oauth_instructions') }}</p>
      <a :href="url" target="_blank" rel="noopener noreferrer">{{ t('mcp.oauth_open') }}</a>
    </template>
    <template #footer>
      <SButton v-if="url" type="primary" @click="show = false; emit('check')">{{ t('mcp.oauth_check') }}</SButton>
    </template>
  </SModal>
</template>
