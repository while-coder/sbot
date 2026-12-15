import { computed, reactive, readonly } from 'vue'
import { getVersion } from '@tauri-apps/api/app'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { relaunch } from '@tauri-apps/plugin-process'
import { check, type Update } from '@tauri-apps/plugin-updater'

type Status = 'idle' | 'checking' | 'unavailable' | 'latest' | 'available' | 'downloading'
  | 'installing' | 'installed' | 'restarting' | 'error'

const state = reactive({
  status: 'idle' as Status,
  currentVersion: '',
  version: '',
  notes: '',
  downloaded: 0,
  total: 0,
  error: '',
  canInstall: false,
})

export const updater = readonly(state)
export const updateBusy = computed(() =>
  ['checking', 'downloading', 'installing', 'restarting'].includes(state.status),
)

let pendingUpdate: Update | null = null

export async function loadDesktopVersion(): Promise<void> {
  if (!isTauri() || state.currentVersion) return
  try {
    state.currentVersion = await getVersion()
  } catch (error) {
    console.warn('[desktop] 获取桌面版本失败', error)
  }
}

export async function checkForUpdate(): Promise<boolean> {
  if (updateBusy.value || state.status === 'installed') return false
  state.status = 'checking'
  state.error = ''
  state.canInstall = false
  state.version = ''
  state.notes = ''
  try {
    const previous = pendingUpdate
    pendingUpdate = null
    await previous?.close()
    if (!isTauri() || !await invoke<boolean>('desktop_update_enabled')) {
      state.status = 'unavailable'
      return false
    }
    pendingUpdate = await check({ timeout: 15_000 })
    if (!pendingUpdate) {
      state.status = 'latest'
      return false
    }
    state.version = pendingUpdate.version
    state.notes = pendingUpdate.body ?? ''
    state.canInstall = true
    state.status = 'available'
    console.info('[updater] 发现新版本', state.version)
    return true
  } catch (error) {
    state.status = 'error'
    state.error = `检查更新失败：${String(error)}`
    console.warn('[updater]', state.error)
    return false
  }
}

export async function installUpdate(): Promise<void> {
  if (!pendingUpdate || !state.canInstall || updateBusy.value) return
  state.status = 'downloading'
  state.downloaded = 0
  state.total = 0
  state.error = ''

  try {
    await pendingUpdate.downloadAndInstall((event) => {
      if (event.event === 'Started') state.total = event.data.contentLength ?? 0
      if (event.event === 'Progress') state.downloaded += event.data.chunkLength
      if (event.event === 'Finished') state.status = 'installing'
    })
    state.status = 'installed'
    state.canInstall = false
    const installedUpdate = pendingUpdate
    pendingUpdate = null
    void installedUpdate.close().catch(() => {})
    console.info('[updater] 更新已安装', state.version)
  } catch (error) {
    state.status = 'error'
    state.error = `安装更新失败：${String(error)}`
    console.error('[updater]', state.error)
  }
}

export async function restartDesktop(): Promise<void> {
  if (state.status !== 'installed') return
  state.status = 'restarting'
  state.error = ''
  try {
    await relaunch()
  } catch (error) {
    state.status = 'installed'
    state.error = `重启失败：${String(error)}`
    console.error('[updater]', state.error)
  }
}
