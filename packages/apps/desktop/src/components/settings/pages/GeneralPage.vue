<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import {
  SButton, SSelect, SSwitch, SFormItem, SFormSection, toast,
} from '@qingfeng346/ui-kit'
import { api } from '../../../lib/api'
import { emitSettingsChanged } from '../../../lib/settingsEvents'
import { themeMode } from '../../../theme/theme'
import type { ThemeMode } from '../../../theme/theme'

interface GeneralSettings {
  autoApproveAllTools?: boolean
  maxImageSize?: number
  contextFileNames?: string[]
}

const loaded = ref(false)
const saving = ref(false)
const autostart = ref<boolean | null>(null)
const updatingAutostart = ref(false)

async function syncAutostart(enabled?: boolean): Promise<void> {
  updatingAutostart.value = true
  try {
    if (enabled !== undefined) {
      await invoke(enabled ? 'plugin:autostart|enable' : 'plugin:autostart|disable')
    }
    autostart.value = await invoke<boolean>('plugin:autostart|is_enabled')
  } catch (error) {
    toast.show('error', `开机启动设置失败：${String(error)}`)
  } finally {
    updatingAutostart.value = false
  }
}

onMounted(() => syncAutostart())

const form = ref<Required<Pick<GeneralSettings, 'autoApproveAllTools' | 'contextFileNames'>> & GeneralSettings>({
  autoApproveAllTools: false,
  maxImageSize: undefined,
  contextFileNames: [],
})

onMounted(async () => {
  try {
    const settings = await api.get<GeneralSettings>('/api/settings')
    form.value = {
      autoApproveAllTools: settings.autoApproveAllTools ?? false,
      maxImageSize: settings.maxImageSize,
      contextFileNames: settings.contextFileNames ?? [],
    }
    loaded.value = true
  } catch (e: any) {
    toast.show('error', e.message)
  }
})

async function save(): Promise<void> {
  saving.value = true
  try {
    await api.put('/api/settings/general', {
      autoApproveAllTools: form.value.autoApproveAllTools,
      maxImageSize: form.value.maxImageSize,
      contextFileNames: form.value.contextFileNames,
    })
    toast.show('success', '已保存')
    emitSettingsChanged()
  } catch (e: any) {
    toast.show('error', e.message)
  } finally {
    saving.value = false
  }
}

const themeOptions = [
  { label: '跟随系统', value: 'system' },
  { label: '浅色', value: 'light' },
  { label: '深色', value: 'dark' },
]

const themeModeValue = computed<ThemeMode>({
  get: () => themeMode.value,
  set: (v) => { themeMode.value = v },
})
</script>

<template>
  <div class="page">
    <SFormSection title="外观">
      <SFormItem label="主题">
        <SSelect v-model:value="themeModeValue" :options="themeOptions" class="narrow" />
        <template #hint>更改立即生效，并在主窗口同步</template>
      </SFormItem>
    </SFormSection>

    <SFormSection title="启动">
      <SFormItem label="开机启动">
        <SSwitch :value="autostart ?? false" :disabled="autostart === null || updatingAutostart"
          @update:value="syncAutostart" />
        <template #hint>登录系统后自动启动 SBot，切换后立即生效</template>
      </SFormItem>
    </SFormSection>

    <SFormSection title="工具审批">
      <SFormItem label="自动审批全部工具">
        <SSwitch v-model:value="form.autoApproveAllTools" />
      </SFormItem>
    </SFormSection>

    <div class="footer">
      <SButton type="primary" :disabled="!loaded" :loading="saving" @click="save">保存</SButton>
    </div>
  </div>
</template>

<style scoped>
.page {
  flex: 1;
  overflow-y: auto;
  padding: 24px 28px;
}
.narrow {
  max-width: 280px;
}
.footer {
  padding: 12px 0 24px;
}
</style>
