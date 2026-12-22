<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { resolveLabels } from '../labels'
import type { ChatLabels } from '../types'
import type { TaskPlanStep } from '../taskPlan'

const props = defineProps<{ steps: TaskPlanStep[]; labels?: ChatLabels }>()
const expanded = ref(false)
const list = ref<HTMLOListElement | null>(null)
const listId = useId()

const L = computed(() => resolveLabels(props.labels))
const statusLabels = computed(() => ({
  pending: L.value.taskPlanPending,
  in_progress: L.value.taskPlanInProgress,
  completed: L.value.taskPlanCompleted,
}))
const completed = computed(() => props.steps.filter(step => step.status === 'completed').length)
const previewIndex = computed(() => {
  const active = props.steps.findIndex(step => step.status === 'in_progress')
  if (active >= 0) return active
  const pending = props.steps.findIndex(step => step.status === 'pending')
  return pending >= 0 ? pending : props.steps.length - 1
})
const visibleSteps = computed(() => {
  const rows = props.steps.map((step, index) => ({ ...step, index }))
  return expanded.value ? rows : rows.filter(row => row.index === previewIndex.value)
})

watch(expanded, (open) => {
  const items = list.value
  if (!items) return
  if (!open) {
    items.scrollTop = 0
    return
  }
  const preview = items.children[previewIndex.value]
  if (preview instanceof HTMLElement) {
    items.scrollTop = preview.offsetTop - (items.clientHeight - preview.offsetHeight) / 2
  }
}, { flush: 'post' })
</script>

<template>
  <aside class="chatui-task-plan" :class="{ 'plan-expanded': expanded }" :aria-label="L.taskPlan">
    <button type="button" class="plan-header" :aria-controls="listId" :aria-expanded="expanded" @click="expanded = !expanded">
      <span class="plan-title">{{ L.taskPlan }}</span>
      <span class="plan-count">{{ completed }}/{{ steps.length }}</span>
      <svg class="plan-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <ol :id="listId" ref="list" class="plan-steps" :tabindex="expanded ? 0 : undefined">
      <li v-for="item in visibleSteps" :key="item.index" class="plan-step" :class="item.status">
        <span class="plan-step-label" :title="expanded ? undefined : item.step">{{ item.index + 1 }}. {{ item.step }}</span>
        <span class="plan-marker" role="img" :aria-label="statusLabels[item.status]" :title="statusLabels[item.status]">
          <svg v-if="item.status === 'completed'" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="m2.6 6 2.2 2.2 4.6-4.7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </li>
    </ol>
  </aside>
</template>

<style scoped>
.chatui-task-plan {
  padding: 4px 10px 12px;
  border-radius: 12px;
  background: var(--chatui-bg-hover);
  background: color-mix(in srgb, var(--chatui-accent) 7%, var(--chatui-bg));
  color: var(--chatui-fg);
  font-size: 13px;
}
.plan-header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  padding: 6px 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.plan-header:hover { background: var(--chatui-bg-hover); }
.plan-title {
  margin-inline-end: auto;
  font-weight: 600;
}
.plan-count { font-variant-numeric: tabular-nums; }
.plan-chevron { flex-shrink: 0; }
.plan-expanded .plan-chevron { transform: rotate(90deg); }
.plan-steps {
  position: relative;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border-radius: 10px;
  background: var(--chatui-bg-surface);
  list-style: none;
}
.plan-expanded .plan-steps {
  max-height: min(210px, 36vh);
  overflow-y: auto;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
}
.plan-step {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 20px;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  min-height: 41px;
  padding: 8px 12px;
  overflow-wrap: anywhere;
  line-height: 1.5;
}
.plan-step + .plan-step { border-top: 1px solid var(--chatui-border); }
.chatui-task-plan:not(.plan-expanded) .plan-step-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.plan-step.in_progress {
  font-weight: 600;
}
.completed .plan-step-label {
  color: var(--chatui-fg-secondary);
  text-decoration: line-through;
}
.plan-marker {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 20px;
  height: 20px;
  border: 1px solid currentColor;
  border-radius: 50%;
  color: var(--chatui-fg-secondary);
}
.in_progress .plan-marker,
.completed .plan-marker { color: var(--chatui-accent); }
.in_progress .plan-marker::after {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  content: '';
}
</style>
