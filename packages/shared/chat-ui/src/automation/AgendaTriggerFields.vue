<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { SButton, SFormItem, SInput, SSelect, STextarea } from '@qingfeng346/ui-kit'
import SessionSelect from './SessionSelect.vue'
import type { TriggerDraft } from './agendaTriggerDraft'

// 事项表单的调度字段。
const props = defineProps<{
  draft: TriggerDraft
  /** 限定投递会话下拉到该 agenda 模板；不传则展示全部会话。 */
  agendaId?: string
}>()

const { t } = useI18n()

const weekdays = [1, 2, 3, 4, 5, 6, 7]

function toggleWindow(): void {
  props.draft.window = props.draft.window ? null : {
    weekdays: [1, 2, 3, 4, 5],
    ranges: [{ start: '09:00', end: '17:00' }],
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}

const kindOptions = [
  { value: 'absolute', label: t('agenda.trigger_absolute') },
  { value: 'interval', label: t('agenda.trigger_interval') },
]
const unitOptions = [
  { value: 'minute', label: t('agenda.unit_minute') },
  { value: 'hour', label: t('agenda.unit_hour') },
  { value: 'day', label: t('agenda.unit_day') },
  { value: 'week', label: t('agenda.unit_week') },
]
const actionOptions = [
  { value: 'notify', label: t('agenda.action_notify') },
  { value: 'notify_and_record', label: t('agenda.action_notify_and_record') },
  { value: 'invoke', label: t('agenda.action_invoke') },
]

</script>

<template>
  <div class="agenda-trigger-fields">
    <SFormItem :label="t('agenda.trigger_kind')">
      <SSelect v-model:value="props.draft.kind" class="agenda-trigger-kind" :options="kindOptions" />
    </SFormItem>

    <div v-if="props.draft.kind === 'absolute'" class="agenda-trigger-block">
      <SFormItem :label="t('agenda.edit_trigger_at')">
        <input v-model="props.draft.at" type="datetime-local" :aria-label="t('agenda.edit_trigger_at')" class="agenda-trigger-datetime" />
      </SFormItem>
    </div>

    <div v-else-if="props.draft.kind === 'interval'" class="agenda-trigger-block">
      <SFormItem :label="t('agenda.edit_trigger_every')">
        <div class="agenda-trigger-every">
          <SInput :value="String(props.draft.amount)" type="number" min="1" class="agenda-trigger-amount" @update:value="(v: string | number) => { props.draft.amount = Number(v) }" />
          <SSelect v-model:value="props.draft.unit" :options="unitOptions" />
        </div>
      </SFormItem>
      <SFormItem :label="t('agenda.edit_trigger_start_at')" :hint="t('agenda.edit_trigger_start_at_hint')">
        <div class="agenda-trigger-due">
          <input v-model="props.draft.startAt" type="datetime-local" :aria-label="t('agenda.edit_trigger_start_at')" class="agenda-trigger-datetime" />
          <SButton v-if="props.draft.startAt" type="outline" size="small" @click="props.draft.startAt = ''">{{ t('agenda.edit_clear_due') }}</SButton>
        </div>
      </SFormItem>
      <SFormItem :label="t('agenda.edit_trigger_count')" :hint="t('agenda.edit_trigger_count_hint')">
        <SInput v-model:value="props.draft.count" type="number" min="1" :placeholder="t('agenda.edit_trigger_count_placeholder')" />
      </SFormItem>
      <label class="agenda-window-toggle">
        <input type="checkbox" :checked="!!props.draft.window" @change="toggleWindow" />
        {{ t('agenda.window_label') }}
      </label>
      <template v-if="props.draft.window">
        <fieldset class="agenda-window-days">
          <legend>{{ t('agenda.window_weekdays') }}</legend>
          <label v-for="day in weekdays" :key="day">
            <input v-model="props.draft.window.weekdays" type="checkbox" :value="day" />
            {{ t(`agenda.weekday_${day}`) }}
          </label>
        </fieldset>
        <SFormItem :label="t('agenda.window_ranges')" :hint="t('agenda.window_hint')">
          <div v-for="(range, index) in props.draft.window.ranges" :key="index" class="agenda-window-range">
            <input v-model="range.start" type="time" :aria-label="t('agenda.window_start')" class="agenda-trigger-datetime" />
            <span aria-hidden="true">–</span>
            <input v-model="range.end" type="time" :aria-label="t('agenda.window_end')" class="agenda-trigger-datetime" />
            <SButton type="outline" size="small" :disabled="props.draft.window.ranges.length === 1"
              @click="props.draft.window.ranges.splice(index, 1)">{{ t('agenda.window_remove') }}</SButton>
          </div>
          <SButton text size="small" @click="props.draft.window.ranges.push({ start: '', end: '' })">
            {{ t('agenda.window_add') }}
          </SButton>
        </SFormItem>
        <SFormItem :label="t('agenda.window_timezone')">
          <SInput v-model:value="props.draft.window.timeZone" placeholder="Asia/Shanghai" />
        </SFormItem>
      </template>
    </div>

    <SFormItem :label="t('agenda.trigger_action')">
      <SSelect v-model:value="props.draft.action" :options="actionOptions" />
    </SFormItem>
    <SFormItem :label="t('agenda.trigger_message') + ' *'">
      <STextarea
        v-model:value="props.draft.message"
        :placeholder="t('agenda.edit_trigger_message_placeholder')"
        :rows="3"
      />
    </SFormItem>
    <SFormItem :label="t('agenda.edit_channel_session')" :hint="t('agenda.edit_channel_session_hint')">
      <SessionSelect
        :model-value="props.draft.channelSessionId || null"
        :agenda="agendaId"
        :empty-label="t('agenda.edit_channel_session_auto')"
        @update:model-value="(v: number | null) => { props.draft.channelSessionId = v ?? 0 }"
      />
    </SFormItem>
  </div>
</template>

<style scoped>
.agenda-trigger-fields {
  display: flex;
  flex-direction: column;
  gap: var(--sui-sp-1);
}
.agenda-trigger-block {
  display: flex;
  flex-direction: column;
  gap: var(--sui-sp-1);
}
.agenda-trigger-kind { width: 140px; }
.agenda-trigger-every {
  display: flex;
  gap: var(--sui-sp-2);
  align-items: center;
}
.agenda-trigger-amount { width: 90px; }
.agenda-window-toggle,
.agenda-window-range {
  display: flex;
  align-items: center;
  gap: var(--sui-sp-2);
}
.agenda-window-days {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sui-sp-3);
  margin: var(--sui-sp-2) 0;
  padding: 0;
  border: 0;
}
.agenda-window-days label { white-space: nowrap; }
.agenda-window-days legend { margin-bottom: var(--sui-sp-2); }
.agenda-window-range { margin-bottom: var(--sui-sp-2); }
.agenda-window-range input { min-width: 0; }
.agenda-trigger-due {
  display: flex;
  gap: var(--sui-sp-2);
  align-items: center;
}
.agenda-trigger-datetime {
  flex: 1;
  height: 32px;
  padding: 0 var(--sui-sp-3);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-sm);
  background: var(--sui-bg);
  color: var(--sui-fg);
  font-size: var(--sui-fs-sm);
  font-family: inherit;
  outline: none;
  color-scheme: light dark;
}
.agenda-trigger-datetime:focus {
  border-color: var(--sui-primary);
}
</style>
