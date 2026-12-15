<script setup lang="ts">
import { computed } from 'vue'
import { resolveLabels } from '../labels'
import type { ChatLabels } from '../types'
import type { TaskPlanStep } from '../taskPlan'

const props = defineProps<{ steps: TaskPlanStep[]; labels?: ChatLabels; inline?: boolean }>()
const emit = defineEmits<{ close: [] }>()

const L = computed(() => resolveLabels(props.labels))
const statusLabels = computed(() => ({
  pending: L.value.taskPlanPending,
  in_progress: L.value.taskPlanInProgress,
  completed: L.value.taskPlanCompleted,
}))
const completed = computed(() => props.steps.filter(step => step.status === 'completed').length)
</script>

<template>
  <aside class="chatui-task-plan" :class="{ 'plan-inline': inline }" :aria-label="L.taskPlan">
    <div v-if="!inline" class="plan-header">
      <h2>{{ L.taskPlan }}</h2>
      <span class="plan-count" role="status">{{ completed }}/{{ steps.length }}</span>
      <button type="button" class="plan-close" :aria-label="L.close" :title="L.close" @click="emit('close')">×</button>
    </div>
    <ol class="plan-steps" :tabindex="inline ? 0 : undefined">
      <li v-for="(item, index) in steps" :key="index" class="plan-step" :class="item.status">
        <span class="plan-marker" role="img" :aria-label="statusLabels[item.status]" :title="statusLabels[item.status]">
          <svg v-if="item.status === 'completed'" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="m2.6 6 2.2 2.2 4.6-4.7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
        <span>{{ item.step }}</span>
      </li>
    </ol>
  </aside>
</template>

<style scoped>
.chatui-task-plan {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--chatui-bg-surface);
  color: var(--chatui-fg);
  font-size: 12px;
}
.plan-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px 8px 14px;
  border-bottom: 1px solid var(--chatui-border);
}
.plan-header h2 {
  flex: 1;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.plan-count {
  color: var(--chatui-fg-secondary);
  font-variant-numeric: tabular-nums;
}
.plan-close {
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--chatui-fg-secondary);
  font: inherit;
  font-size: 18px;
  cursor: pointer;
}
.plan-close:hover { background: var(--chatui-bg-hover); }
.plan-steps {
  display: grid;
  align-content: start;
  gap: 3px;
  margin: 0;
  padding: 8px;
  overflow-y: auto;
  list-style: none;
}
.plan-inline {
  border-radius: 5px;
  background: var(--chatui-bg-code);
}
.plan-inline .plan-steps {
  max-height: min(280px, 45vh);
}

.plan-step {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  padding: 7px 6px;
  border-radius: 6px;
  overflow-wrap: anywhere;
  line-height: 1.5;
}
.plan-step.in_progress {
  background: var(--chatui-bg-active);
  font-weight: 600;
}
.plan-step.completed { color: var(--chatui-fg-secondary); }
.plan-marker {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 13px;
  height: 13px;
  margin-top: 2px;
  border: 1px solid currentColor;
  border-radius: 50%;
  color: var(--chatui-fg-secondary);
}
.in_progress .plan-marker { color: var(--chatui-accent); }
.in_progress .plan-marker::after {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  content: '';
}
</style>
