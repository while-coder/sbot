<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { listen } from '@tauri-apps/api/event'
import { ChatView, ChatEventType, WebSocketTransport } from '@sbot/chat-ui'
import type { ChatEvent, IChatTransport } from '@sbot/chat-ui'
import { SModal, toast } from '@qingfeng346/ui-kit'
import SplashGate from './SplashGate.vue'
import OnboardingCard from './OnboardingCard.vue'
import SettingsApp from './settings/SettingsApp.vue'
import { backend } from '../lib/backend'
import { api } from '../lib/api'
import { BUILTIN_AGENT_IDS, LEGACY_DEFAULT_AGENT_IDS, ensureBuiltinAgents } from '../lib/defaultAgent'

const ready = computed(() => backend.phase === 'ready' && !!backend.baseUrl)

// ── Transport（backend 就绪时创建一次；ChatView 重挂时会自行 disconnect/connect，实例可复用） ──

const transport = ref<IChatTransport | null>(null)

// 最近一次聊天流活动时间：设置变更后判断重挂是否安全
let lastChatActivity = 0

function buildTransport(): WebSocketTransport {
  const t = new WebSocketTransport(backend.baseUrl)
  t.onEvent((event: ChatEvent) => {
    if (event.type !== ChatEventType.ConnectionStatus) lastChatActivity = Date.now()
  })
  return t
}

watch(ready, (isReady) => {
  transport.value = isReady ? buildTransport() : null
}, { immediate: true })

// ── Onboarding：没有可用模型时显示引导卡 ──

const modelsConfigured = ref<boolean | null>(null)
const builtinAgentIds = ref(BUILTIN_AGENT_IDS)

async function refreshModelsConfigured(): Promise<void> {
  try {
    const settings = await api.get<{
      models?: Record<string, { model?: string }>
      agents?: Record<string, unknown>
    }>('/api/settings')
    builtinAgentIds.value = [
      ...BUILTIN_AGENT_IDS,
      ...LEGACY_DEFAULT_AGENT_IDS.filter(id => settings?.agents?.[id]),
    ]
    const models = settings?.models ?? {}
    const configured = Object.values(models).some(entry => !!entry.model?.trim())
    if (configured && modelsConfigured.value !== true) await ensureBuiltinAgents(models)
    modelsConfigured.value = configured
  } catch {
    modelsConfigured.value = true
  }
}

watch(ready, (isReady) => {
  if (isReady) void refreshModelsConfigured()
  else modelsConfigured.value = null
}, { immediate: true })

function openModelsSettings(): void {
  openSettings('models')
}

// ── 设置 modal：菜单/引导卡统一入口（Rust 菜单广播 sbot://open-settings） ──

type SettingsPage = 'general' | 'models' | 'about'

const settingsOpen = ref(false)
const settingsPage = ref<SettingsPage>('general')
const settingsNavigation = ref(0)

function openSettings(page: SettingsPage): void {
  settingsPage.value = page
  settingsNavigation.value++
  settingsOpen.value = true
}

const unlistenOpenSettings = listen<{ page?: string | null }>('sbot://open-settings', (e) => {
  const page = e.payload?.page
  openSettings(page === 'models' || page === 'about' ? page : 'general')
})

// ── 设置变更 → 等聊天流空闲后重挂 ChatView（ChatView 仅 mount 时拉一次配置） ──

const settingsVersion = ref(0)
let idleTimer: ReturnType<typeof setInterval> | null = null

function stopIdleWatch(): void {
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null }
}

function remountWhenIdle(): void {
  if (Date.now() - lastChatActivity > 5_000) {
    settingsVersion.value++
    stopIdleWatch()
    return
  }
  if (!idleTimer) toast.show('info', '配置已更新，将在当前回复完成后应用')
}

const unlistenPromise = listen('sbot://settings-changed', () => {
  void refreshModelsConfigured()
  stopIdleWatch()
  remountWhenIdle()
  idleTimer = setInterval(remountWhenIdle, 2_000)
})

onUnmounted(() => {
  stopIdleWatch()
  void unlistenPromise.then((unlisten) => unlisten())
  void unlistenOpenSettings.then((unlisten) => unlisten())
})
</script>

<template>
  <SplashGate v-if="!ready" />

  <div v-else class="main-app">
    <OnboardingCard v-if="modelsConfigured === false" @configure="openModelsSettings" />
    <ChatView
      v-else-if="transport && modelsConfigured"
      :key="settingsVersion"
      :transport="transport"
      :show-attachments="true"
      layout-mode="auto"
      :builtin-agent-ids="builtinAgentIds"
      :hide-saver-select="true"
    />

    <SModal
      v-model:show="settingsOpen"
      title="设置"
      width="xl"
      draggable
      :mask-closable="false"
      class="settings-modal"
    >
      <SettingsApp v-if="settingsOpen" :key="settingsNavigation" :initial-page="settingsPage" />
    </SModal>
  </div>
</template>

<style scoped>
.main-app {
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>

<style>
/* SModal teleport 到 body，需用全局样式定制设置 modal：撑高 + 去掉 body 默认内边距。
   注意透传 class 落在遮罩层 .s-modal-overlay 上，高度必须选中其内的 .s-modal-box；
   若直接设在遮罩上，fixed+inset:0 的遮罩会变成顶部 780px 的一条，底部漏出未遮暗的背景 */
.settings-modal .s-modal-box {
  height: min(86vh, 780px);
}
.settings-modal .s-modal-body {
  padding: 0;
  display: flex;
}
.settings-modal .s-modal-body > * {
  flex: 1;
  min-width: 0;
}
</style>
