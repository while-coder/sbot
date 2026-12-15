<script setup lang="ts">
import type { ChatLabels } from '../types'
import type { BuiltInToolDetail } from '../toolCallFormat'
import TaskPlanPanel from './TaskPlanPanel.vue'

const props = defineProps<{ detail: BuiltInToolDetail; labels: Required<ChatLabels> }>()

function changeLabel(kind: string) {
  switch (kind) {
    case 'add': return props.labels.toolFileAdded
    case 'update': return props.labels.toolFileUpdated
    case 'delete': return props.labels.toolFileDeleted
    default: return kind
  }
}
</script>

<template>
  <template v-if="detail.kind === 'command'">
    <pre class="builtin-block builtin-code" tabindex="0" :aria-label="labels.toolCommand">{{ detail.command }}</pre>
    <div v-if="detail.cwd" class="builtin-meta">
      <span>{{ labels.workpath }}</span>
      <code>{{ detail.cwd }}</code>
    </div>
  </template>
  <TaskPlanPanel v-else-if="detail.kind === 'plan'" :steps="detail.steps" :labels="labels" inline />
  <ul v-else-if="detail.kind === 'files'" class="builtin-block builtin-files" tabindex="0" :aria-label="labels.toolFileChange">
    <li v-for="(change, index) in detail.changes" :key="index">
      <span class="builtin-change" :data-kind="change.kind">{{ changeLabel(change.kind) }}</span>
      <code>{{ change.path }}</code>
    </li>
  </ul>
  <template v-else>
    <div class="builtin-meta">
      <span>{{ labels.agent }}</span>
      <code>{{ detail.agentId }}</code>
    </div>
    <div class="builtin-block builtin-task" tabindex="0">{{ detail.task }}</div>
  </template>
</template>

<style scoped>
.builtin-block {
  min-width: 0;
  max-height: min(280px, 45vh);
  overflow: auto;
  overflow-wrap: anywhere;
  margin: 0;
  padding: 8px 10px;
  border-radius: 5px;
  background: var(--chatui-bg-code);
}
.builtin-code,
.builtin-task {
  white-space: pre-wrap;
  line-height: 1.5;
}
.builtin-code,
code {
  font-family: var(--chatui-font-family-mono);
}
.builtin-meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  color: var(--chatui-fg-secondary);
}
.builtin-meta > span { flex-shrink: 0; }
.builtin-meta > code {
  color: var(--chatui-fg);
  overflow-wrap: anywhere;
}
.builtin-files {
  list-style: none;
}
.builtin-files > li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 4px 0;
}
.builtin-change {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  color: var(--chatui-fg-secondary);
  background: var(--chatui-bg-hover);
  font-size: 11px;
}
.builtin-change[data-kind="add"] {
  color: var(--chatui-diff-add-fg);
  background: var(--chatui-diff-add-bg);
}
.builtin-change[data-kind="delete"] {
  color: var(--chatui-diff-del-fg);
  background: var(--chatui-diff-del-bg);
}
</style>
