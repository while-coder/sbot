<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChatView, WebSocketTransport } from '@sbot/chat-ui'
import type { SessionItem } from '@sbot/chat-ui'
import '@sbot/chat-ui/themes/variables.css'
// Light theme is loaded as the base (sets all --chatui-* on :root).
// Admin's <html data-theme="dark"> overrides happen via the rules in the non-scoped
// <style> block below (and in MessageList.vue), so we avoid a duplicate full dark import here.
import '@sbot/chat-ui/themes/theme-light.css'
import { SButton } from '@qingfeng346/ui-kit'
import AgendaListModal from '@/components/modals/AgendaListModal.vue'
import MemoryListModal from '@/components/modals/MemoryListModal.vue'

const { t } = useI18n()
const transport = new WebSocketTransport()
const SESSION_KEY = 'sbot:admin:active-session'
const initialSessionId = sessionStorage.getItem(SESSION_KEY)
const agendaListModal = ref<InstanceType<typeof AgendaListModal>>()
const memoryListModal = ref<InstanceType<typeof MemoryListModal>>()

function rememberSession(id: string | null) {
  if (id === null) sessionStorage.removeItem(SESSION_KEY)
  else sessionStorage.setItem(SESSION_KEY, id)
}

function openAgenda(session: SessionItem) {
  if (!session.agenda) return
  agendaListModal.value?.openByAgendaId(session.agenda, session.name || session.id)
}

function openMemory(session: SessionItem) {
  if (!session.memory) return
  memoryListModal.value?.openByMemoryId(session.memory, session.name || session.id)
}
</script>

<template>
  <main class="admin-chat" :aria-label="t('nav.chat')">
    <ChatView
      :transport="transport"
      :labels="{ settings: t('nav.session_status') }"
      :initial-session-id="initialSessionId"
      :initial-session-bar-width="248"
      @session-change="rememberSession"
    >
      <template #session-sidebar-heading>
        <h2 class="history-heading">{{ t('nav.chat_history') }}</h2>
      </template>
      <template #status-actions="{ session }">
        <SButton v-if="session?.agenda" type="outline" size="small" @click="openAgenda(session)">
          {{ t('agenda.title') }}
        </SButton>
        <SButton v-if="session?.memory" type="outline" size="small" @click="openMemory(session)">
          {{ t('memory.title') }}
        </SButton>
      </template>
    </ChatView>
  </main>
  <AgendaListModal ref="agendaListModal" />
  <MemoryListModal ref="memoryListModal" />
</template>

<style scoped>
.admin-chat {
  height: 100%;
  background: var(--sui-bg);
}
.history-heading {
  padding: 18px 16px 14px;
  color: var(--sui-fg);
  font-size: 15px;
  font-weight: 650;
}
.admin-chat :deep(.chatui-session-bar-header) {
  padding: 0 12px 10px;
  border-bottom: 0;
}
.admin-chat :deep(.chatui-session-bar-search) {
  margin: 0 12px 6px;
  border: 1px solid var(--chatui-border);
  border-radius: 7px;
  background: var(--chatui-bg);
}
.admin-chat :deep(.chatui-session-bar-search:focus-within) {
  border-color: var(--chatui-border-focus);
}
.admin-chat :deep(.chatui-session-list) {
  padding-inline: 8px;
}
.admin-chat :deep(.chatui-messages) {
  max-width: 872px;
  margin-inline: auto;
  padding: 16px;
}
.admin-chat :deep(.chatui-input-wrap > *) {
  max-width: 840px;
  margin-inline: auto;
}
@media (max-width: 768px) {
  .admin-chat :deep(.chatui-messages) { padding: 12px 8px; }
}
</style>

<!--
  Dark theme overrides for all --chatui-* tokens used by @sbot/chat-ui components.
  Values are kept in sync with packages/shared/chat-ui/src/themes/theme-dark.css.
-->
<style>
html[data-theme="dark"] {
  --chatui-bg: #1a1a1a;
  --chatui-bg-surface: #252525;
  --chatui-bg-hover: #2e2e2e;
  --chatui-bg-active: #363636;
  --chatui-fg: #e0e0e0;
  --chatui-fg-primary: #e0e0e0;
  --chatui-fg-secondary: #888888;
  --chatui-border: rgba(255, 255, 255, 0.1);
  --chatui-border-subtle: rgba(255, 255, 255, 0.06);
  --chatui-border-focus: #528bff;
  --chatui-accent: #528bff;

  --chatui-btn-bg: #528bff;
  --chatui-btn-fg: #ffffff;
  --chatui-btn-hover: #4078e6;
  --chatui-btn-danger: #f87171;

  --chatui-bg-human: #333333;
  --chatui-fg-human: #ededed;
  --chatui-border-human: rgba(255, 255, 255, 0.14);
  --chatui-bg-ai: #2a2a2a;
  --chatui-fg-ai: #e0e0e0;
  --chatui-bg-tool: rgba(120, 100, 40, 0.2);
  --chatui-fg-tool: #fbbf24;
  --chatui-bg-code: rgba(255, 255, 255, 0.06);

  --chatui-think-fg: #a78bfa;
  --chatui-think-bg: rgba(167, 139, 250, 0.12);
  --chatui-think-border: rgba(167, 139, 250, 0.3);

  --chatui-ask-bg: #1e2a3a;
  --chatui-ask-border: #2d6ca3;
  --chatui-ask-title: #7dd3fc;
  --chatui-ask-label: #93c5fd;
  --chatui-ask-focus: #38bdf8;

  --chatui-approval-bg: #2a2418;
  --chatui-approval-border: #a68a2a;
  --chatui-approval-toggle: #f59e0b;
  --chatui-approval-key: #fcd34d;
  --chatui-approval-val: #d4c8a0;
  --chatui-approval-args-bg: rgba(120, 100, 40, 0.15);
  --chatui-approval-full-bg: rgba(120, 100, 40, 0.2);

  --chatui-usage-input: #60a5fa;
  --chatui-usage-output: #a78bfa;
  --chatui-usage-sep: rgba(255, 255, 255, 0.1);
  --chatui-usage-op: #555555;
  --chatui-usage-cache: #4ade80;
  --chatui-usage-cache-creation: #94a3b8;
  --chatui-usage-total: #e0e0e0;
  --chatui-usage-track: rgba(255, 255, 255, 0.1);

  --chatui-diff-meta-bg: #22272e;
  --chatui-diff-meta-fg: #adbac7;
  --chatui-diff-hunk-bg: rgba(56, 139, 253, 0.16);
  --chatui-diff-hunk-fg: #79c0ff;
  --chatui-diff-add-bg: rgba(46, 160, 67, 0.22);
  --chatui-diff-add-fg: #7ee787;
  --chatui-diff-del-bg: rgba(248, 81, 73, 0.18);
  --chatui-diff-del-fg: #ffa198;
  --chatui-diff-line-no: #8b949e;

  --chatui-blockquote-border: #555555;
  --chatui-chip-bg: #528bff;
  --chatui-chip-fg: #ffffff;
}
</style>
