<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AppSettings, SessionItem } from '../types'
import type { AutomationPage } from './types'
import AgendaView from './AgendaView.vue'
import MemoryView from './MemoryView.vue'

const props = defineProps<{
  page: AutomationPage
  session: SessionItem | null
  settings: AppSettings
}>()

const { t } = useI18n()
const profileId = computed(() => props.session?.[props.page] ?? props.settings.channels?.web?.[props.page])
const profileName = computed(() => {
  if (!profileId.value) return ''
  const profiles = props.page === 'agenda' ? props.settings.agendaProfiles : props.settings.memoryProfiles
  return profiles?.[profileId.value]?.name || profileId.value
})
</script>

<template>
  <section class="automation-workspace" aria-labelledby="automation-workspace-title">
    <div v-if="page === 'agenda' && profileId" class="automation-workspace__body automation-workspace__body--agenda">
      <AgendaView :key="profileId" :agenda-id="profileId">
        <template #heading>
          <header class="automation-workspace__agenda-heading">
            <h2 id="automation-workspace-title">{{ t('agenda.title') }}</h2>
            <p v-if="profileName">{{ profileName }}</p>
          </header>
        </template>
      </AgendaView>
    </div>
    <template v-else>
      <header class="automation-workspace__header">
        <h2 id="automation-workspace-title">{{ t(page === 'agenda' ? 'agenda.title' : 'memory.nav_title') }}</h2>
        <p v-if="profileName">{{ profileName }}</p>
      </header>
      <div class="automation-workspace__body">
        <MemoryView v-if="profileId" :key="profileId" :memory-id="profileId" inline />
        <p v-else class="automation-workspace__empty">
          {{ t(page === 'agenda' ? 'agenda.no_profile' : 'memory.no_profile') }}
        </p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.automation-workspace {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  background: var(--chatui-bg);
}

.automation-workspace__header,
.automation-workspace__agenda-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.automation-workspace__header {
  padding: 14px clamp(12px, 3vw, 28px);
  border-bottom: 1px solid var(--chatui-border);
}

.automation-workspace__header h2 { margin: 0; font-size: 16px; font-weight: 650; }
.automation-workspace__agenda-heading h2 { margin: 0; font-size: 22px; font-weight: 650; }
.automation-workspace__agenda-heading p,
.automation-workspace__header p,
.automation-workspace__empty { margin: 0; color: var(--chatui-fg-secondary); overflow-wrap: anywhere; }

.automation-workspace__body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px clamp(12px, 3vw, 28px);
}

.automation-workspace__body--agenda {
  padding-block: clamp(16px, 3vw, 36px);
}

.automation-workspace__empty { padding: 12px 0; }
</style>
