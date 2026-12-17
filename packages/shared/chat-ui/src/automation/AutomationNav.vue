<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { AutomationPage } from './types'

defineProps<{ active: AutomationPage | null }>()
const emit = defineEmits<{ select: [page: AutomationPage] }>()
const { t } = useI18n()
</script>

<template>
  <div class="automation-nav">
    <button type="button" :aria-current="active === 'agenda' ? 'page' : undefined" @click="emit('select', 'agenda')">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4.5" width="14" height="13" rx="2" />
        <path d="M6.5 2.5v4m7-4v4M3 8.5h14m-9 4 1.5 1.5 3-3" />
      </svg>
      <span>{{ t('agenda.title') }}</span>
    </button>
    <button type="button" :aria-current="active === 'memory' ? 'page' : undefined" @click="emit('select', 'memory')">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="3" width="12" height="14" rx="2" />
        <path d="M7 3v14m3-10h3m-3 3h3" />
      </svg>
      <span>{{ t('memory.nav_title') }}</span>
    </button>
  </div>
</template>

<style scoped>
.automation-nav {
  display: grid;
  gap: 2px;
  padding: 2px 8px 8px;
  flex-shrink: 0;
}

.automation-nav button {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--chatui-fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.automation-nav button:hover { background: var(--chatui-bg-hover); }
.automation-nav button[aria-current="page"] {
  background: var(--chatui-bg-active);
  color: var(--chatui-fg-primary);
  font-weight: 600;
}
.automation-nav svg { width: 16px; height: 16px; flex-shrink: 0; }
</style>
