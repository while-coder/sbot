<script setup lang="ts">
import type { AgendaToolDetail } from '../agendaToolFormat'
import type { ChatLabels } from '../types'

defineProps<{ detail: AgendaToolDetail; labels: Required<ChatLabels> }>()
</script>

<template>
  <section v-if="detail.kind === 'agenda-create'" class="agenda-tool" :aria-label="labels.toolAgendaCreate">
    <div class="agenda-tool__heading">
      <strong>{{ detail.task }}</strong>
      <span v-if="detail.result" class="agenda-tool__status">{{ detail.result }}</span>
    </div>
    <dl class="agenda-tool__fields">
      <div v-if="detail.schedule">
        <dt>{{ labels.toolAgendaSchedule }}</dt>
        <dd>{{ detail.schedule }}</dd>
      </div>
      <div v-if="detail.window">
        <dt>{{ labels.toolAgendaWindow }}</dt>
        <dd>{{ detail.window }}</dd>
      </div>
      <div v-if="detail.next || detail.first">
        <dt>{{ detail.next ? labels.toolAgendaNext : labels.toolAgendaFirst }}</dt>
        <dd>{{ detail.next || detail.first }}</dd>
      </div>
      <div>
        <dt>{{ labels.toolAgendaAction }}</dt>
        <dd>{{ detail.action }}</dd>
      </div>
      <div v-if="detail.limit">
        <dt>{{ labels.toolAgendaLimit }}</dt>
        <dd>{{ detail.limit }}</dd>
      </div>
    </dl>
    <dl v-if="detail.message" class="agenda-tool__message">
      <dt>{{ detail.messageLabel }}</dt>
      <dd>{{ detail.message }}</dd>
    </dl>
  </section>
  <section v-else class="agenda-tool" :aria-label="labels.toolAgendaList">
    <ul v-if="detail.items.length" class="agenda-tool__list" role="list">
      <li v-for="item in detail.items" :key="item.id">
        <span class="agenda-tool__id">#{{ item.id }}</span>
        <strong>{{ item.task }}</strong>
        <span v-if="item.next" class="agenda-tool__time" :title="labels.toolAgendaNext">{{ item.next }}</span>
        <span class="agenda-tool__status">{{ item.status }}</span>
      </li>
    </ul>
    <p v-else>{{ labels.toolAgendaEmpty }}</p>
    <p v-if="detail.hasMore" class="agenda-tool__more">{{ labels.toolAgendaMore }}</p>
  </section>
</template>

<style scoped>
.agenda-tool {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--chatui-border);
  border-radius: 5px;
  background: var(--chatui-bg-surface);
  overflow-wrap: anywhere;
}

.agenda-tool__heading,
.agenda-tool__fields,
.agenda-tool__list li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.agenda-tool__fields { column-gap: 20px; }

.agenda-tool dl,
.agenda-tool dd,
.agenda-tool p {
  margin: 0;
}

.agenda-tool dt,
.agenda-tool__id,
.agenda-tool__more {
  color: var(--chatui-fg-secondary);
}

.agenda-tool__status {
  padding: 1px 6px;
  border-radius: 10px;
  background: var(--chatui-bg-code);
  color: var(--chatui-fg-secondary);
  white-space: nowrap;
}

.agenda-tool__message {
  padding-top: 6px;
  border-top: 1px solid var(--chatui-border);
}

.agenda-tool__message dd { white-space: pre-wrap; }

.agenda-tool__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.agenda-tool__list li + li {
  padding-top: 5px;
  margin-top: 5px;
  border-top: 1px solid var(--chatui-border);
}

.agenda-tool__list strong { flex: 1 1 150px; }
.agenda-tool__time { font-variant-numeric: tabular-nums; }
</style>
