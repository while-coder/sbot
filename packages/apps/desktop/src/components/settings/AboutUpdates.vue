<script setup lang="ts">
import { computed } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { SButton, toast } from '@qingfeng346/ui-kit'
import { checkForUpdate, installUpdate, restartDesktop, updateBusy, updater } from '../../lib/updater'

const statusText = {
  idle: '',
  checking: '正在检查更新…',
  unavailable: '此安装包未启用应用内更新。可前往 GitHub Releases 下载新版本。',
  latest: '当前已是最新版本。',
  available: '发现新版本',
  downloading: '正在下载更新…',
  installing: '正在安装更新…',
  installed: '安装完成，重启后使用新版本。',
  restarting: '正在重启…',
  error: '更新失败。',
}

const progress = computed(() => updater.total
  ? Math.min(100, Math.round(updater.downloaded / updater.total * 100))
  : 0)

async function openReleases(): Promise<void> {
  try {
    await invoke('plugin:opener|open_url', { url: 'https://github.com/while-coder/sbot/releases' })
  } catch (error) {
    toast.show('error', String(error))
  }
}
</script>

<template>
  <div class="about-updates">
    <div class="actions">
      <SButton
        v-if="updater.status === 'installed' || updater.status === 'restarting'"
        type="primary"
        :disabled="updateBusy"
        @click="restartDesktop"
      >
        立即重启
      </SButton>
      <template v-else>
        <SButton
          :type="updater.canInstall ? 'outline' : 'primary'"
          :disabled="updateBusy"
          @click="checkForUpdate"
        >
          检查更新
        </SButton>
        <SButton v-if="updater.canInstall" type="primary" :disabled="updateBusy" @click="installUpdate">
          {{ updater.status === 'error' ? '重试安装' : '下载并安装' }}
        </SButton>
        <SButton v-if="updater.status === 'unavailable'" type="outline" @click="openReleases">查看发布版本</SButton>
      </template>
    </div>

    <p v-if="statusText[updater.status]" role="status">
      {{ statusText[updater.status] }}<template v-if="updater.status === 'available'"> {{ updater.version }}</template>
    </p>

    <div v-if="updater.status === 'downloading'" class="download">
      <progress v-if="updater.total" :value="progress" max="100" aria-label="下载进度" />
      <progress v-else aria-label="正在下载" />
      <span>{{ updater.total ? `${progress}%` : `${(updater.downloaded / 1048576).toFixed(1)} MB` }}</span>
    </div>

    <section v-if="updater.notes" class="notes">
      <h4>更新内容</h4>
      <div>{{ updater.notes }}</div>
    </section>
    <p v-if="updater.error" class="error" role="alert">{{ updater.error }}</p>
  </div>
</template>

<style scoped>
.about-updates {
  display: grid;
  gap: 10px;
  margin-top: 20px;
  font-size: 13px;
}
.about-updates p {
  margin: 0;
}
.actions, .download {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
progress {
  width: 240px;
  max-width: 100%;
  accent-color: var(--sui-primary);
}
.notes {
  padding: 12px 16px;
  border: 1px solid var(--sui-border);
  border-radius: 8px;
}
.notes h4 {
  margin: 0 0 8px;
}
.notes div {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.error {
  color: var(--sui-error, #be123c);
  overflow-wrap: anywhere;
}
</style>
