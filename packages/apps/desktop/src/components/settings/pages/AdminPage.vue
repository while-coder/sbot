<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { SButton } from '@qingfeng346/ui-kit'
import { invoke } from '@tauri-apps/api/core'
import { emitSettingsChanged } from '../../../lib/settingsEvents'
import { resolvedThemeRef } from '../../../theme/theme'

const props = defineProps<{
  section: 'channels' | 'skills' | 'mcp' | 'agents'
  title: string
}>()
const emit = defineEmits<{ settingsChanged: [] }>()

const port = ref<number>()
const url = computed(() => {
  if (!port.value) return
  const target = new URL('/webui/', 'http://127.0.0.1:' + port.value)
  target.searchParams.set('desktopSettings', resolvedThemeRef.value)
  target.hash = `/settings/${props.section}`
  return target
})
const frame = ref<HTMLIFrameElement>()
const status = ref<'loading' | 'ready' | 'failed'>('loading')
let loadTimeout: ReturnType<typeof setTimeout>

function waitForPage() {
  status.value = 'loading'
  clearTimeout(loadTimeout)
  loadTimeout = setTimeout(() => { status.value = 'failed' }, 15_000)
}

async function retry() {
  status.value = 'loading'
  port.value = undefined
  try {
    port.value = await invoke<number>('ensure_backend')
  } catch {
    status.value = 'failed'
  }
}

function onMessage(event: MessageEvent) {
  if (event.origin !== url.value?.origin || event.source !== frame.value?.contentWindow) return
  if (event.data === 'sbot:desktop-settings-ready') {
    clearTimeout(loadTimeout)
    status.value = 'ready'
  }
  if (event.data === 'sbot:desktop-settings-changed') {
    emitSettingsChanged()
    emit('settingsChanged')
  }
}

onMounted(() => {
  window.addEventListener('message', onMessage)
  void retry()
})
watch(url, target => {
  if (target) waitForPage()
})
onUnmounted(() => {
  window.removeEventListener('message', onMessage)
  clearTimeout(loadTimeout)
})
</script>

<template>
  <iframe
    v-show="status === 'ready'"
    v-if="url"
    ref="frame"
    class="admin-frame"
    :src="url.href"
    :title="title"
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
  />
  <div v-if="status !== 'ready'" class="status" role="status">
    <span v-if="status === 'loading'">正在加载{{ title }}…</span>
    <template v-else>
      <span>无法加载{{ title }}</span>
      <SButton size="small" type="outline" @click="retry">重试</SButton>
    </template>
  </div>
</template>

<style scoped>
.admin-frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
.status {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 24px;
  color: var(--sui-fg-muted);
  font-size: 13px;
}
</style>
