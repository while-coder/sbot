<script setup lang="ts">
import { ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { SButton, SInfoRow, SInfoTable, toast } from '@qingfeng346/ui-kit'
import { backend } from '../../../lib/backend'
import { api } from '../../../lib/api'
import { updater } from '../../../lib/updater'
import AboutUpdates from '../AboutUpdates.vue'

const about = ref<{ name?: string; version?: string; description?: string }>({})

watch(() => backend.phase, async (phase) => {
  if (phase !== 'ready') return
  try {
    about.value = await api.get<{ name?: string; version?: string; description?: string }>('/api/about')
  } catch (error) {
    console.warn('[desktop] 获取后端版本失败', error)
  }
}, { immediate: true })

async function runAction(command: string): Promise<void> {
  try {
    await invoke(command)
  } catch (error) {
    toast.show('error', String(error))
  }
}
</script>

<template>
  <div class="page">
    <SInfoTable>
      <SInfoRow label="应用">SBot Desktop</SInfoRow>
      <SInfoRow label="桌面版本">{{ updater.currentVersion || '—' }}</SInfoRow>
      <SInfoRow label="后端版本">{{ about.version || '-' }}</SInfoRow>
      <SInfoRow label="服务地址">{{ backend.baseUrl || '-' }}</SInfoRow>
      <SInfoRow label="后端进程">
        {{ backend.phase === 'ready'
          ? (backend.owned ? '由桌面端启动（退出时自动回收）' : '复用本机已运行的 sbot 服务')
          : backend.message }}
      </SInfoRow>
    </SInfoTable>

    <p v-if="about.description" class="desc">{{ about.description }}</p>

    <AboutUpdates />

    <div class="actions">
      <SButton type="outline" @click="runAction('open_desktop_log_dir')">打开桌面日志目录</SButton>
      <SButton type="outline" @click="runAction('open_log_dir')">打开后端日志目录</SButton>
      <SButton v-if="backend.phase === 'ready'" type="outline" @click="runAction('open_admin_ui')">打开 Admin Web UI</SButton>
    </div>
    <p v-if="backend.phase === 'ready'" class="hint">
      Agent 与 MCP 的高级配置可在 Admin Web UI 中管理。
    </p>
  </div>
</template>

<style scoped>
.page {
  flex: 1;
  overflow-y: auto;
  padding: 24px 28px;
}
.desc {
  margin: 16px 0 0;
  font-size: 13px;
  color: var(--sui-fg-muted, #8a8f98);
}
.actions {
  margin-top: 20px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.hint {
  margin-top: 12px;
  font-size: 12px;
  color: var(--sui-fg-disabled, #b0b4ba);
}
</style>
