<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { SSelect } from '@qingfeng346/ui-kit'
import { useAutomationApi } from './api'

interface ChannelSession {
  id: number
  channelId: string
  sessionId: string
  sessionName?: string | null
  autoSessionName?: string | null
  agenda?: string | null
}

const props = withDefaults(defineProps<{
  /** 选中的频道会话 db id；null = 未选 / 自动。 */
  modelValue: number | null
  /** 仅展示绑定到该 agenda 模板的会话；无匹配时回退到全部，避免下拉为空。 */
  agenda?: string
  /** 是否提供"空"选项（none / auto）。 */
  includeEmpty?: boolean
  /** 空选项的显示文案，缺省 "--"。 */
  emptyLabel?: string
  /** 空选项是否禁用（必选场景下作占位符）。 */
  emptyDisabled?: boolean
  size?: 'small' | 'medium'
}>(), {
  includeEmpty: true,
  emptyDisabled: false,
  size: 'medium',
})

const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>()

const apiFetch = useAutomationApi()
const sessions = ref<ChannelSession[]>([])
const channels = ref<Record<string, { name?: string }>>({})

onMounted(async () => {
  const [sessionResult, settingsResult] = await Promise.allSettled([
    apiFetch('/api/channel-sessions'),
    apiFetch('/api/settings'),
  ])
  if (sessionResult.status === 'fulfilled') sessions.value = sessionResult.value?.data ?? []
  if (settingsResult.status === 'fulfilled') channels.value = settingsResult.value?.data?.channels ?? {}
})

interface Group { channelName: string; sessions: ChannelSession[] }

function sessionText(s: ChannelSession): string {
  return s.sessionName || s.autoSessionName || s.sessionId || `#${s.id}`
}

/** 按频道分组（optgroup 头即频道名，便于识别）。agenda 过滤无匹配时回退全部。 */
const groups = computed<Group[]>(() => {
  let list = sessions.value
  if (props.agenda) {
    const matched = list.filter(s => s.agenda === props.agenda)
    list = matched.length ? matched : list
  }
  const map = new Map<string, ChannelSession[]>()
  for (const s of list) {
    const arr = map.get(s.channelId) || []
    arr.push(s)
    map.set(s.channelId, arr)
  }
  return [...map.entries()].map(([channelId, arr]) => ({ channelName: channels.value[channelId]?.name || channelId, sessions: arr }))
})

// 选中值不在可见分组里（会话被删/未绑定该 agenda）时补一条占位，避免值显示丢失。
const orphan = computed<ChannelSession | null>(() => {
  const v = props.modelValue
  if (v == null || v <= 0) return null
  if (groups.value.some(g => g.sessions.some(s => s.id === v))) return null
  return sessions.value.find(s => s.id === v) ?? { id: v, channelId: '', sessionId: String(v) }
})

const selectValue = computed(() => (props.modelValue == null || props.modelValue <= 0) ? '' : String(props.modelValue))

function onUpdate(v: string | number) {
  const s = String(v)
  emit('update:modelValue', s === '' ? null : Number(s))
}

// 新 SSelect 无 optgroup 支持：每个频道组拍平成一条禁用的频道名头项 + 该组会话项。
// 头项值带 __group_ 前缀，不会与会话 id 冲突。
const options = computed(() => [
  ...(props.includeEmpty ? [{ value: '', label: props.emptyLabel || '--', disabled: props.emptyDisabled }] : []),
  ...(orphan.value ? [{ value: String(orphan.value.id), label: sessionText(orphan.value) }] : []),
  ...groups.value.flatMap(g => [
    { value: `__group_${g.channelName}`, label: g.channelName, disabled: true },
    ...g.sessions.map(s => ({ value: String(s.id), label: sessionText(s) })),
  ]),
])
</script>

<template>
  <SSelect :value="selectValue" :size="size" :options="options" @update:value="onUpdate" />
</template>
