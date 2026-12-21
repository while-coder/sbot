<script setup lang="ts">
import type { ChatLabels } from '../types'
import type { BuiltInToolDetail } from '../toolCallFormat'
import TaskPlanPanel from './TaskPlanPanel.vue'
import AgendaToolDetails from './AgendaToolDetails.vue'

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
  <div v-else-if="detail.kind === 'command-process'" class="builtin-meta">
    <code>{{ detail.process }}</code>
    <span v-if="detail.wait">{{ detail.wait }}</span>
  </div>
  <TaskPlanPanel v-else-if="detail.kind === 'plan'" :steps="detail.steps" :labels="labels" inline />
  <ul v-else-if="detail.kind === 'files'" class="builtin-block builtin-files" tabindex="0" :aria-label="labels.toolFileChange">
    <li v-for="(change, index) in detail.changes" :key="index">
      <span class="builtin-change" :data-kind="change.kind">{{ changeLabel(change.kind) }}</span>
      <code>{{ change.path }}</code>
    </li>
  </ul>
  <section v-else-if="detail.kind === 'ask'" class="builtin-ask" :aria-label="labels.toolAsk">
    <div v-if="detail.title" class="builtin-ask-title">{{ detail.title }}</div>
    <div v-for="(question, index) in detail.questions" :key="index" class="builtin-ask-question">
      <div class="builtin-ask-label">{{ question.label }}</div>
      <ul v-if="question.options?.length" class="builtin-ask-options">
        <li v-for="(option, optionIndex) in question.options" :key="optionIndex">{{ option }}</li>
      </ul>
      <dl v-if="question.answer?.length" class="builtin-ask-answer">
        <dt>{{ labels.toolAskAnswer }}</dt>
        <dd v-for="(answer, answerIndex) in question.answer" :key="answerIndex">{{ answer }}</dd>
      </dl>
    </div>
  </section>
  <AgendaToolDetails v-else-if="detail.kind === 'agenda-create' || detail.kind === 'agenda-list'" :detail="detail" :labels="labels" />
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
.builtin-ask {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--chatui-ask-border);
  border-radius: 6px;
  background: var(--chatui-ask-bg);
  overflow-wrap: anywhere;
}
.builtin-ask-title,
.builtin-ask-label {
  font-weight: 600;
  white-space: pre-wrap;
}
.builtin-ask-question + .builtin-ask-question {
  padding-top: 8px;
  border-top: 1px solid var(--chatui-ask-border);
}
.builtin-ask-options {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
  list-style: none;
  margin: 5px 0 0;
  padding: 0;
  color: var(--chatui-fg-secondary);
}
.builtin-ask-options li {
  padding: 2px 6px;
  border: 1px solid var(--chatui-ask-border);
  border-radius: 4px;
}
.builtin-ask-answer {
  margin: 5px 0 0;
  padding-inline-start: 8px;
  border-inline-start: 2px solid var(--chatui-ask-border);
}
.builtin-ask-answer dt { color: var(--chatui-fg-secondary); }
.builtin-ask-answer dd { margin: 0; white-space: pre-wrap; }
</style>
