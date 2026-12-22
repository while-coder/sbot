<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ServerChatShell, WebSocketTransport, useServerSelection } from '@sbot/chat-ui'
import type { RemoteEntry } from '@sbot/chat-ui'
import { SMessageHost } from '@qingfeng346/ui-kit'
import ThemeMenu from './ThemeMenu.vue'
import '@sbot/chat-ui/themes/variables.css'
import lightThemeCSS from '@sbot/chat-ui/themes/theme-light.css?inline'
import darkThemeCSS from '@sbot/chat-ui/themes/theme-dark.css?inline'
import '@sbot/chat-ui/themes/theme-pwa.css'
import '@sbot/chat-ui/themes/sbot-ui-bridge.css'

const REMOTES_KEY = 'sbot-app-remotes'
const THEME_KEY = 'sbot-app-theme'

type ThemeMode = 'system' | 'light' | 'dark'

function readStorage(key: string): string | null {
  try { return window.localStorage?.getItem(key) ?? null }
  catch { return null }
}

function writeStorage(key: string, value: string) {
  try { window.localStorage?.setItem(key, value) }
  catch {}
}

function loadRemotes(): RemoteEntry[] {
  try {
    const parsed = JSON.parse(readStorage(REMOTES_KEY) || '[]')
    return Array.isArray(parsed) ? parsed : []
  }
  catch { return [] }
}
function saveRemotes(list: RemoteEntry[]) {
  writeStorage(REMOTES_KEY, JSON.stringify(list))
}

const promptHost = ref('')
const password = ref('')
let answer: ((value: string) => void) | undefined

function finishPrompt(value: string) {
  answer?.(value)
  answer = undefined
  promptHost.value = ''
  password.value = ''
}

async function connectDesktop(baseUrl: string) {
  promptHost.value = baseUrl
  const value = await new Promise<string>(resolve => { answer = resolve })
  if (!value) throw new Error('已取消连接')
  const response = await fetch(baseUrl + '/desktop/login', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: value }),
  })
  if (response.status === 429) throw Error('尝试过于频繁，请稍后再试')
  if (!response.ok) throw Error('访问密码错误')
  const transport = new WebSocketTransport(baseUrl, undefined, await response.json())
  await transport.getSettings()
  return transport
}

const {
  remotes,
  phase,
  transport,
  currentBaseUrl,
  connectError,
  connecting,
  selectLocal,
  selectRemote,
  addRemote,
  updateRemote,
  removeRemote,
  switchServer,
} = useServerSelection<WebSocketTransport>({
  formatConnectError: (url, error) => error instanceof Error && !(error instanceof TypeError) ? error.message : '无法连接服务器 ' + url,
  initialRemotes: loadRemotes(),
  adapter: {
    saveRemotes,
    connect: async (baseUrl) => {
      const nextTransport = new WebSocketTransport(baseUrl)
      try {
        await nextTransport.getSettings()
        return nextTransport
      } catch (error) {
        nextTransport.disconnect()
        if ((error as { desktop?: boolean })?.desktop) return connectDesktop(baseUrl)
        throw error
      }
    },
    disconnect: (currentTransport) => currentTransport.disconnect(),
  },
})

const themeMode = ref<ThemeMode>(((): ThemeMode => {
  const v = readStorage(THEME_KEY)
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
})())

const mq = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null
const themeStyleEl = document.createElement('style')
themeStyleEl.id = 'sbot-app-theme'
document.head.appendChild(themeStyleEl)

const resolvedTheme = computed<'light' | 'dark'>(() =>
  themeMode.value === 'system' ? (mq?.matches ? 'dark' : 'light') : themeMode.value,
)

function applyTheme(t: 'light' | 'dark') {
  themeStyleEl.textContent = t === 'dark' ? darkThemeCSS : lightThemeCSS
  document.documentElement.dataset.theme = t
}

watch(resolvedTheme, applyTheme, { immediate: true })
watch(themeMode, (m) => writeStorage(THEME_KEY, m))

function onSystemChange() {
  if (themeMode.value === 'system') applyTheme(resolvedTheme.value)
}

function addSystemThemeListener() {
  if (!mq) return
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onSystemChange)
  else mq.addListener?.(onSystemChange)
}

function removeSystemThemeListener() {
  if (!mq) return
  if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onSystemChange)
  else mq.removeListener?.(onSystemChange)
}

onMounted(addSystemThemeListener)
onUnmounted(removeSystemThemeListener)

</script>

<template>
  <div class="desktop-app">
    <SMessageHost confirm-text="确定" cancel-text="取消" />
    <div v-if="promptHost" class="password-mask">
      <form @submit.prevent="finishPrompt(password)">
        <strong>连接 {{ promptHost }}</strong>
        <span v-if="promptHost.startsWith('http:')">连接未加密，请确认网络和地址可信。</span>
        <input v-model="password" type="password" placeholder="Desktop 访问密码" autofocus />
        <button :disabled="!password">连接</button>
        <button type="button" @click="finishPrompt('')">取消</button>
      </form>
    </div>
    <ServerChatShell
      :phase="phase"
      :remotes="remotes"
      :transport="transport"
      :current-base-url="currentBaseUrl"
      :connect-error="connectError"
      :connecting="connecting"
      :show-attachments="true"
      :show-workbench="false"
      @select-local="selectLocal"
      @select-remote="selectRemote"
      @add-remote="addRemote"
      @update-remote="updateRemote"
      @remove-remote="removeRemote"
      @switch-server="switchServer"
    >
      <template #picker-actions>
        <ThemeMenu :mode="themeMode" @update="(m) => themeMode = m" />
      </template>
      <template #server-actions>
        <ThemeMenu :mode="themeMode" @update="(m) => themeMode = m" />
      </template>
    </ServerChatShell>
  </div>
</template>

<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 14px;
  color: var(--chatui-fg);
  background: var(--chatui-bg);
  overflow: hidden;
}
</style>

<style scoped>
.password-mask { position: fixed; inset: 0; background: #0006; z-index: 20; display: grid; place-items: center; }
form { color: var(--chatui-fg); display: grid; gap: 12px; padding: 20px; background: var(--chatui-bg); border-radius: 12px; max-width: 90vw; overflow-wrap: anywhere; }
form input, form button { color: inherit; background: var(--chatui-bg); border: 1px solid var(--chatui-border); border-radius: 6px; padding: 8px; font: inherit; }
.desktop-app {
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
