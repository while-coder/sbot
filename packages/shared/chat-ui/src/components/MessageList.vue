<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { MessageRole, MessageKind } from '../types'
import type { StoredMessage, ToolCall, ChatLabels, DisplayContent, ToolCallEvent, ToolApprovalPayload } from '../types'

function isArchived(m: StoredMessage): boolean {
  return m.kind === MessageKind.Archive
}
function isCommand(m: StoredMessage): boolean {
  return m.kind === MessageKind.Command
}
function isException(m: StoredMessage): boolean {
  return m.kind === MessageKind.Exception
}
function rowKindClass(m: StoredMessage) {
  return {
    archived:  isArchived(m),
    command:   isCommand(m),
    exception: isException(m),
  }
}
import { fmtTs, fmtDateSep, getContentParts } from '../messageRender'
import { presentToolCall, resultPreviewFromMessage, toolCountLabel } from '../toolCallFormat'
import { UPDATE_PLAN_TOOL_NAME } from '../taskPlan'
import { resolveLabels, tpl } from '../labels'
import BuiltInToolArgs from './BuiltInToolArgs.vue'
import ContentParts from './_ContentParts.vue'
import ThinkDrawer from './ThinkDrawer.vue'
import ImageLightbox from './ImageLightbox.vue'

const props = withDefaults(defineProps<{
  messages: StoredMessage[]
  thinksUrlPrefix?: string | null
  tasksUrlPrefix?: string | null
  showDateSeparators?: boolean
  isStreaming?: boolean
  streamingContent?: DisplayContent
  taskStreams?: Record<string, DisplayContent>
  pendingApproval?: ToolCallEvent
  labels?: ChatLabels
  fetchFn?: (url: string) => Promise<any>
  onThinkClick?: (thinkId: string, taskId?: string, opts?: { live?: boolean }) => void
}>(), {
  thinksUrlPrefix: null,
  tasksUrlPrefix: null,
  showDateSeparators: false,
  isStreaming: false,
  streamingContent: '',
  onThinkClick: undefined,
})
const emit = defineEmits<{ approve: [payload: ToolApprovalPayload] }>()

const L = computed(() => resolveLabels(props.labels))

const toolResultMap = computed(() => {
  const map = new Map<string, StoredMessage>()
  for (const msg of props.messages) {
    if (msg.message.role === MessageRole.Tool && msg.message.tool_call_id) {
      map.set(msg.message.tool_call_id, msg)
    }
  }
  return map
})

const toolResultPreviewMap = computed(() => {
  const map = new Map<string, string>()
  for (const [toolCallId, msg] of toolResultMap.value) {
    if (msg.message.status === 'running') continue
    const preview = resultPreviewFromMessage(msg)
    if (preview) map.set(toolCallId, preview)
  }
  return map
})

const expandedToolCalls = ref<Set<string>>(new Set())

function messageKey(msg: StoredMessage, idx: number): string {
  if (msg.id != null) return `id:${msg.id}`
  const message = msg.message
  const role = String(message.role)
  const createdAt = msg.createdAt ?? 'na'
  const toolCallId = 'tool_call_id' in message ? (message.tool_call_id ?? '') : ''
  const toolCallIds = 'tool_calls' in message && message.tool_calls
    ? message.tool_calls.map((tc: ToolCall) => tc.id).join(',')
    : ''
  const thinkId = msg.thinkId ?? ''
  return [role, createdAt, msg.kind, toolCallId, toolCallIds, thinkId, idx].join(':')
}

function isToolCallExpanded(id: string): boolean {
  return expandedToolCalls.value.has(id)
}

function toggleToolCall(id: string): void {
  const next = new Set(expandedToolCalls.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedToolCalls.value = next
}

function sameDay(a?: number, b?: number) {
  if (!a || !b) return false
  return new Date(a * 1000).toDateString() === new Date(b * 1000).toDateString()
}

function showDateSep(idx: number) {
  if (!props.showDateSeparators) return false
  const msg = props.messages[idx]
  if (!msg?.createdAt) return false
  if (idx === 0) return true
  return !sameDay(msg.createdAt, props.messages[idx - 1]?.createdAt)
}

const lightboxRef = ref<InstanceType<typeof ImageLightbox>>()
const openLightbox = (src: string) => lightboxRef.value?.open(src)

const thinkDrawerRef = ref<InstanceType<typeof ThinkDrawer>>()
function openThink(thinkId: string, taskId?: string, opts?: { live?: boolean }) {
  if (props.onThinkClick) props.onThinkClick(thinkId, taskId, opts)
  else thinkDrawerRef.value?.open(thinkId, taskId, opts)
}

function findToolResult(toolCallId: string): StoredMessage | undefined {
  return toolResultMap.value.get(toolCallId)
}

/**
 * 子任务进行中：开启 think 流时后端先落一条 `status: 'running'` 的占位工具消息
 * （带 thinkId/taskId，kind 为 command 不进 LLM 上下文），完成后被真实结果按
 * tool_call_id 覆盖 —— 故这里只看 toolResultMap 里的最终态。
 */
function isToolRunning(toolCallId: string): boolean {
  return findToolResult(toolCallId)?.message.status === 'running'
}

function toolStatusLabel(toolCallId: string) {
  const result = findToolResult(toolCallId)
  if (result?.message.status === 'error') return 'toolFailed'
  if ((!result || result.message.status === 'running') && props.pendingApproval?.toolCallId === toolCallId) return 'toolPendingApproval'
  if (result?.message.status === 'running') return 'toolRunning'
  return result ? 'toolCompleted' : 'toolWaiting'
}

/** 运行中的 thinkId 集合，用于在子任务结束时通知已打开的 Drawer 停止轮询。 */
const runningThinkIds = computed(() => {
  const ids = new Set<string>()
  for (const msg of toolResultMap.value.values()) {
    if (msg.message.status === 'running' && msg.thinkId) ids.add(msg.thinkId)
  }
  return ids
})

watch(runningThinkIds, (now, prev) => {
  if (!prev) return
  for (const id of prev) {
    if (!now.has(id)) thinkDrawerRef.value?.setLive(id, false)
  }
})

/** True when the row should be skipped (tool results are rendered nested inside their AI parent). */
function isEmbeddedTool(msg: StoredMessage): boolean {
  return msg.message.role === MessageRole.Tool && !!msg.message.tool_call_id
}

const messageRows = computed(() => {
  const rows: { msg: StoredMessage; key: string; dateSep: boolean; showMessage: boolean; calls: ToolCall[] }[] = []
  for (const [index, msg] of props.messages.entries()) {
    const dateSep = showDateSep(index)
    const allCalls = msg.message.role === MessageRole.AI ? msg.message.tool_calls ?? [] : []
    const calls = allCalls.filter(call => call.name !== UPDATE_PLAN_TOOL_NAME)
    const hasContent = getContentParts(msg.message.content).length > 0
    const planOnly = allCalls.length > 0 && !calls.length && !hasContent
    const showMessage = !planOnly && !isEmbeddedTool(msg)
    if (!showMessage && !dateSep) continue

    const previous = rows.at(-1)
    if (calls.length && previous?.calls.length && !dateSep && !hasContent
      && msg.kind === previous.msg.kind && msg.taskId === previous.msg.taskId && msg.thinkId === previous.msg.thinkId) {
      for (const call of calls) previous.calls.push(call)
    } else {
      rows.push({ msg, key: messageKey(msg, index), dateSep, showMessage, calls })
    }
  }

  return rows.map(({ calls, ...row }) => {
    const counts = new Map<ReturnType<typeof toolCountLabel>, number>()
    let failed = 0
    let awaitingApproval = false
    let awaitingAnswer = false
    let running = false
    const tools = calls.map(call => {
      const category = toolCountLabel(call.name)
      counts.set(category, (counts.get(category) ?? 0) + 1)
      const result = findToolResult(call.id)?.message
      const presentation = presentToolCall(call, L.value, result)
      const detail = presentation.detail
      const baseStatus = toolStatusLabel(call.id)
      const status = detail?.kind === 'ask' && baseStatus === 'toolWaiting' ? 'toolAskWaiting'
        : detail?.kind === 'ask' && detail.answered ? 'toolAskAnswered' : baseStatus
      if (status === 'toolFailed') failed++
      if (status === 'toolPendingApproval') awaitingApproval = true
      if (status === 'toolAskWaiting') awaitingAnswer = true
      if (status === 'toolRunning') running = true
      const resultDuplicatesDetail = presentation.resultInDetail || status === 'toolAskAnswered'
        || (result?.status === 'success' && (detail?.kind === 'plan' || detail?.kind === 'files'))
      const preview = result?.content !== presentation.summary && !resultDuplicatesDetail
        ? toolResultPreviewMap.value.get(call.id)
        : undefined
      const terminalOutput = detail?.kind === 'command' || detail?.kind === 'command-process'
      return { call, status, presentation, preview, terminalOutput }
    })
    const activeStatus = awaitingApproval ? 'toolPendingApproval'
      : awaitingAnswer ? 'toolAskWaiting' : running ? 'toolRunning' : undefined
    return {
      ...row,
      tools,
      summary: [...counts].map(([label, count]) => tpl(L.value[label], { count })).join(' · '),
      failed,
      activeStatus,
    }
  })
})

function contentCharLen(content?: DisplayContent): number {
  if (!content) return 0
  if (typeof content === 'string') return content.length
  let n = 0
  for (const p of content) {
    if (typeof p === 'string') n += p.length
    else if (p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string') {
      n += p.text.length
    }
  }
  return n
}
</script>

<template>
  <div class="chatui-messages">
    <div v-if="messages.length === 0 && !isStreaming" class="chatui-empty">{{ L.noHistory }}</div>

    <template v-for="{ msg, key, dateSep, showMessage, tools, summary, failed, activeStatus } in messageRows" :key="key">
      <div v-if="dateSep" class="chatui-date-sep">
        <span>{{ fmtDateSep(msg.createdAt, L.dateToday, L.dateYesterday) }}</span>
      </div>

      <template v-if="showMessage">
        <!-- Human message -->
        <div v-if="msg.message.role === MessageRole.Human" class="msg-row human" :class="rowKindClass(msg)">
          <div class="msg-bubble human">
            <div class="msg-role-bar">
              <span class="msg-role">{{ L.roleUser }}</span>
              <span v-if="isArchived(msg)" class="msg-archived-tag">{{ L.archivedTag }}</span>
              <span v-if="isCommand(msg)" class="msg-kind-tag msg-kind-command">{{ L.commandTag }}</span>
              <span v-if="isException(msg)" class="msg-kind-tag msg-kind-exception">{{ L.exceptionTag }}</span>
              <span v-if="msg.createdAt" class="msg-time">{{ fmtTs(msg.createdAt) }}</span>
              <div v-if="msg.thinkId && thinksUrlPrefix" class="think-toggle" @click="openThink(msg.thinkId!, msg.taskId)">
                <span>▸</span><span>{{ L.think }}</span>
              </div>
            </div>
            <ContentParts :content="msg.message.content" plain @open-image="openLightbox" />
          </div>
        </div>

        <!-- AI message -->
        <div v-else-if="msg.message.role === MessageRole.AI" class="msg-row ai" :class="rowKindClass(msg)">
          <div v-if="getContentParts(msg.message.content).length > 0" class="msg-bubble ai">
            <div class="msg-role-bar">
              <span class="msg-role">{{ L.roleAi }}</span>
              <span v-if="isArchived(msg)" class="msg-archived-tag">{{ L.archivedTag }}</span>
              <span v-if="isCommand(msg)" class="msg-kind-tag msg-kind-command">{{ L.commandTag }}</span>
              <span v-if="isException(msg)" class="msg-kind-tag msg-kind-exception">{{ L.exceptionTag }}</span>
              <span v-if="msg.createdAt" class="msg-time">{{ fmtTs(msg.createdAt) }}</span>
              <div v-if="msg.thinkId && thinksUrlPrefix" class="think-toggle" @click="openThink(msg.thinkId!, msg.taskId)">
                <span>▸</span><span>{{ L.think }}</span>
              </div>
            </div>
            <ContentParts :content="msg.message.content" @open-image="openLightbox" />
          </div>

          <!-- Tool calls -->
          <div v-if="tools.length" class="msg-tool-calls">
            <div v-if="!getContentParts(msg.message.content).length && (isArchived(msg) || isCommand(msg) || isException(msg) || (msg.thinkId && thinksUrlPrefix))" class="tool-call-group-label msg-role">
              <span v-if="isArchived(msg) && !msg.message.content" class="msg-archived-tag">{{ L.archivedTag }}</span>
              <span v-if="isCommand(msg) && !msg.message.content" class="msg-kind-tag msg-kind-command">{{ L.commandTag }}</span>
              <span v-if="isException(msg) && !msg.message.content" class="msg-kind-tag msg-kind-exception">{{ L.exceptionTag }}</span>
              <button v-if="msg.thinkId && thinksUrlPrefix && !msg.message.content" type="button" class="think-toggle" @click="openThink(msg.thinkId, msg.taskId)">
                <span>▸</span><span>{{ L.think }}</span>
              </button>
            </div>
            <details class="tool-call-group">
              <summary class="tool-call-group-summary">
                <span class="tool-call-group-icon" aria-hidden="true">≡</span>
                <span class="tool-call-group-title">{{ summary }}</span>
                <span v-if="activeStatus" class="tool-call-status" :data-status="activeStatus">{{ L[activeStatus] }}</span>
                <span v-if="failed" class="tool-call-status" data-status="toolFailed">{{ tpl(L.toolFailedCount, { count: failed }) }}</span>
                <span class="tool-call-chevron" aria-hidden="true"></span>
              </summary>
              <div v-for="{ call: tc, status, presentation, preview, terminalOutput } in tools" :key="tc.id" class="tool-call-item">
                <div class="tool-call-head" :class="{ expanded: isToolCallExpanded(tc.id) }">
                  <button
                    type="button"
                    class="tool-call-header"
                    :aria-expanded="isToolCallExpanded(tc.id)"
                    @click="toggleToolCall(tc.id)"
                  >
                    <span class="tool-call-indicator" :data-status="status" aria-hidden="true">{{ status === 'toolCompleted' || status === 'toolAskAnswered' ? '✓' : status === 'toolFailed' ? '!' : '·' }}</span>
                    <span class="tool-call-caption">
                      <span class="tool-call-name" :class="{ 'tool-call-name-built-in': presentation.detail }" :title="tc.name">{{ presentation.title }}</span>
                      <span v-if="!isToolCallExpanded(tc.id) && presentation.summary" class="tool-call-inline-args" :title="presentation.summary">{{ presentation.summary }}</span>
                      <span v-if="!isToolCallExpanded(tc.id) && preview" class="tool-call-result-preview" :title="preview">{{ preview }}</span>
                    </span>
                    <span class="tool-call-status" :data-status="status">{{ presentation.statusText ?? L[status] }}</span>
                    <span class="tool-call-chevron" aria-hidden="true"></span>
                  </button>
                  <button
                    v-if="isToolRunning(tc.id) && !isToolCallExpanded(tc.id) && findToolResult(tc.id)?.thinkId && thinksUrlPrefix"
                    type="button"
                    class="think-toggle tool-call-think"
                    @click="openThink(findToolResult(tc.id)!.thinkId!, findToolResult(tc.id)!.taskId, { live: true })"
                  >{{ L.think }}</button>
                </div>
                <div v-if="isToolCallExpanded(tc.id)" class="tool-call-detail">
                  <BuiltInToolArgs v-if="presentation.detail" :detail="presentation.detail" :labels="L" />
                  <div v-else class="tool-call-detail-label">{{ L.toolArgs }}</div>
                  <component :is="presentation.detail ? 'details' : 'div'" v-if="tc.args != null" class="tool-call-raw">
                    <summary v-if="presentation.detail">{{ L.toolRawArgs }}</summary>
                    <pre class="tool-call-args" tabindex="0" :aria-label="L.toolArgs">{{ JSON.stringify(tc.args, null, 2) }}</pre>
                  </component>
                  <p v-else class="tool-call-empty">{{ L.toolNoArgs }}</p>
                  <component
                    :is="presentation.resultInDetail ? 'details' : 'div'"
                    v-if="findToolResult(tc.id)"
                    class="tool-call-result"
                    :class="{ 'tool-call-raw': presentation.resultInDetail }"
                  >
                    <summary v-if="presentation.resultInDetail">{{ L.toolRawResult }}</summary>
                    <div class="tool-call-result-top">
                      <template v-if="!isToolRunning(tc.id) && status !== 'toolAskAnswered'">
                        <div class="tool-call-detail-label">{{ L.toolResult }}</div>
                        <span v-if="contentCharLen(findToolResult(tc.id)!.message.content)" class="msg-char-len">
                          {{ tpl(L.toolResultChars, { count: contentCharLen(findToolResult(tc.id)!.message.content) }) }}
                        </span>
                      </template>
                      <button
                        v-if="findToolResult(tc.id)?.thinkId && thinksUrlPrefix"
                        type="button"
                        class="think-toggle"
                        @click="openThink(findToolResult(tc.id)!.thinkId!, findToolResult(tc.id)!.taskId, { live: isToolRunning(tc.id) })"
                      >{{ L.think }}</button>
                    </div>
                    <template v-if="!isToolRunning(tc.id) && status !== 'toolAskAnswered'">
                      <div v-if="getContentParts(findToolResult(tc.id)!.message.content).length" class="tool-call-output"
                        :class="{ 'tool-call-terminal': terminalOutput }" role="group" tabindex="0" :aria-label="L.toolResult">
                        <ContentParts :content="findToolResult(tc.id)!.message.content"
                          :plain="presentation.resultInDetail || terminalOutput" text-class="md-content tool-result-content"
                          @open-image="openLightbox" />
                      </div>
                      <p v-else class="tool-call-empty">{{ L.toolEmptyResult }}</p>
                    </template>
                  </component>
                </div>
              </div>
            </details>
          </div>
        </div>

        <!-- Tool message (standalone, no tool_call_id) -->
        <div v-else-if="msg.message.role === MessageRole.Tool" class="msg-row ai" :class="rowKindClass(msg)">
          <div class="msg-bubble tool">
            <div class="msg-role-bar">
              <span class="msg-role">Tool{{ msg.message.name ? ` · ${msg.message.name}` : '' }}</span>
              <span v-if="isArchived(msg)" class="msg-archived-tag">{{ L.archivedTag }}</span>
              <span v-if="isCommand(msg)" class="msg-kind-tag msg-kind-command">{{ L.commandTag }}</span>
              <span v-if="isException(msg)" class="msg-kind-tag msg-kind-exception">{{ L.exceptionTag }}</span>
            </div>
            <ContentParts :content="msg.message.content" @open-image="openLightbox" />
          </div>
        </div>

        <!-- System / other -->
        <div v-else class="msg-row ai" :class="rowKindClass(msg)">
          <div class="msg-bubble ai">
            <div class="msg-role-bar">
              <span class="msg-role">{{ msg.message.role }}</span>
              <span v-if="isArchived(msg)" class="msg-archived-tag">{{ L.archivedTag }}</span>
              <span v-if="isCommand(msg)" class="msg-kind-tag msg-kind-command">{{ L.commandTag }}</span>
              <span v-if="isException(msg)" class="msg-kind-tag msg-kind-exception">{{ L.exceptionTag }}</span>
              <span v-if="msg.createdAt" class="msg-time">{{ fmtTs(msg.createdAt) }}</span>
            </div>
            <ContentParts :content="msg.message.content" @open-image="openLightbox" />
          </div>
        </div>
      </template>
    </template>

    <!-- Streaming -->
    <div v-if="isStreaming" class="msg-row ai">
      <div class="msg-bubble ai streaming">
        <div class="msg-role-bar"><span class="msg-role">{{ L.roleAi }}</span></div>
        <template v-if="streamingContent && (typeof streamingContent === 'string' ? streamingContent : streamingContent.length)">
          <ContentParts :content="streamingContent" :show-audio="false" @open-image="openLightbox" />
        </template>
        <span v-else class="chatui-thinking">{{ L.thinking }}</span>
      </div>
    </div>

    <ThinkDrawer
      v-if="thinksUrlPrefix"
      ref="thinkDrawerRef"
      :thinks-url-prefix="thinksUrlPrefix"
      :tasks-url-prefix="tasksUrlPrefix"
      :task-streams="taskStreams"
      :pending-approval="pendingApproval?.approvalOnce ? pendingApproval : undefined"
      :labels="labels"
      :fetch-fn="fetchFn"
      @approve="emit('approve', $event)"
    />
    <ImageLightbox ref="lightboxRef" :labels="labels" />
  </div>
</template>

<style scoped>
.chatui-messages {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.chatui-empty {
  text-align: center;
  color: var(--chatui-fg-secondary);
  padding: 60px 0;
}
.chatui-date-sep {
  text-align: center;
  padding: 8px 0;
  font-size: 11px;
  color: var(--chatui-fg-secondary);
}
.chatui-date-sep span {
  background: var(--chatui-bg-surface);
  padding: 2px 12px;
  border-radius: 10px;
  border: 1px solid var(--chatui-border);
}

/* Message rows */
.msg-row {
  display: flex;
  flex-direction: column;
  margin-bottom: 8px;
}
.msg-row.human { align-items: flex-end; }
.msg-row.ai { align-items: flex-start; }

/* Bubbles */
.msg-bubble {
  max-width: 90%;
  padding: 8px 12px;
  border-radius: 8px;
  line-height: 1.5;
  overflow-wrap: break-word;
}
/* 底色是中性灰，与 AI 侧对比很弱 —— 靠一圈细边框把气泡边界撑出来 */
.msg-bubble.human {
  background: var(--chatui-bg-human);
  color: var(--chatui-fg-human);
  border: 1px solid var(--chatui-border-human, var(--chatui-border));
  border-bottom-right-radius: 2px;
}
.msg-bubble.ai {
  background: var(--chatui-bg-ai);
  color: var(--chatui-fg-ai);
  border-bottom-left-radius: 2px;
}
.msg-bubble.tool {
  background: var(--chatui-bg-tool);
  color: var(--chatui-fg-tool);
  font-family: monospace;
  font-size: 12px;
  border-bottom-left-radius: 2px;
}
.msg-bubble.streaming { opacity: 0.85; }

/* Role bar */
.msg-role-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.msg-bubble.human .msg-role-bar {
  justify-content: flex-end;
}
.msg-role {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--chatui-fg-secondary);
  white-space: nowrap;
}
.msg-time {
  font-size: 10px;
  color: var(--chatui-fg-secondary);
  white-space: nowrap;
}
.msg-char-len {
  font-size: 10px;
  color: var(--chatui-fg-secondary);
  white-space: nowrap;
  opacity: 0.8;
}

/* Markdown content */
:deep(.md-content p) { margin: 0 0 6px; }
:deep(.md-content p:last-child) { margin-bottom: 0; }
:deep(.md-content pre) {
  background: var(--chatui-bg-code);
  padding: 8px;
  border-radius: 4px;
  overflow-x: auto;
  margin: 6px 0;
}
:deep(.md-content code) {
  font-family: var(--chatui-font-family-mono);
  font-size: 0.9em;
}
:deep(.md-content :not(pre) > code) {
  background: var(--chatui-bg-code);
  padding: 1px 4px;
  border-radius: 3px;
}
:deep(.md-content ul), :deep(.md-content ol) {
  padding-left: 20px;
  margin: 4px 0;
}
:deep(.md-content blockquote) {
  border-left: 3px solid var(--chatui-blockquote-border);
  padding: 2px 10px;
  margin: 4px 0;
  opacity: 0.85;
}

/* Inline media */
:deep(.inline-image) { margin: 6px 0; }
:deep(.inline-image-thumb) {
  max-width: 240px;
  max-height: 240px;
  border-radius: 6px;
  cursor: pointer;
  transition: opacity 0.15s;
}
:deep(.inline-image-thumb:hover) { opacity: 0.85; }
:deep(.inline-audio) { margin: 6px 0; }
:deep(.inline-audio audio) { max-width: 100%; border-radius: 6px; }

/* Tool calls */
.msg-tool-calls {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  margin-top: 4px;
  font-size: 12px;
}
.tool-call-group-label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0 0 5px 2px;
}
.tool-call-group {
  border-bottom: 1px solid var(--chatui-border);
}
.tool-call-group-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 0 8px;
  color: var(--chatui-fg-secondary);
  cursor: pointer;
  list-style: none;
}
.tool-call-group-summary::-webkit-details-marker {
  display: none;
}
.tool-call-group-summary:hover {
  background: var(--chatui-bg-hover);
}
.tool-call-group-icon {
  font-size: 16px;
  flex: none;
}
.tool-call-group-title {
  flex: 1;
  min-width: 0;
  padding-block: 6px;
}
.tool-call-item {
  margin-inline-start: 14px;
  padding-inline-start: 6px;
  border-inline-start: 1px solid var(--chatui-border);
}
.tool-call-item:last-child {
  margin-bottom: 8px;
}
.tool-call-head {
  display: flex;
  align-items: flex-start;
  min-width: 0;
}
.tool-call-head:hover,
.tool-call-head.expanded {
  background: var(--chatui-bg-hover);
}
.tool-call-header {
  flex: 1;
  display: grid;
  grid-template-columns: 13px minmax(0, 1fr) auto 9px;
  align-items: center;
  column-gap: 8px;
  min-width: 0;
  min-height: 32px;
  padding: 5px 8px;
  border: 0;
  background: transparent;
  color: var(--chatui-fg);
  font: inherit;
  line-height: 1.4;
  cursor: pointer;
  text-align: left;
}
.tool-call-group-summary:focus-visible,
.tool-call-header:focus-visible,
.tool-call-detail :focus-visible,
.tool-call-think:focus-visible {
  outline: 2px solid var(--chatui-border-focus);
  outline-offset: -2px;
}
.tool-call-name,
.tool-call-inline-args,
.tool-call-result-preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-call-name {
  flex: 0 1 auto;
  max-width: 100%;
  font-family: var(--chatui-font-family-mono);
  font-weight: 600;
}
.tool-call-caption {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.tool-call-indicator {
  color: var(--chatui-fg-secondary);
  text-align: center;
}
.tool-call-indicator[data-status="toolCompleted"],
.tool-call-indicator[data-status="toolAskAnswered"] {
  color: var(--chatui-diff-add-fg);
}
.tool-call-indicator[data-status="toolFailed"] {
  color: var(--chatui-diff-del-fg);
}
.tool-call-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 10px;
  padding: 1px 6px;
  background: var(--chatui-bg-code);
  color: var(--chatui-fg-secondary);
  font-size: 11px;
  white-space: nowrap;
}
.tool-call-status[data-status="toolRunning"] {
  color: var(--chatui-think-fg);
  background: var(--chatui-think-bg);
}
.tool-call-status[data-status="toolRunning"]::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  animation: think-live-pulse 1.2s ease-in-out infinite;
}
.tool-call-status[data-status="toolPendingApproval"] {
  color: var(--chatui-approval-toggle);
  background: var(--chatui-approval-bg);
}
.tool-call-status[data-status="toolAskWaiting"] {
  color: var(--chatui-fg);
  background: var(--chatui-ask-bg);
  box-shadow: inset 0 0 0 1px var(--chatui-ask-border);
}
.tool-call-status[data-status="toolFailed"] {
  color: var(--chatui-diff-del-fg);
  background: var(--chatui-diff-del-bg);
}
.tool-call-chevron {
  flex: none;
  width: 6px;
  height: 6px;
  margin-inline: 2px;
  border-right: 1.5px solid var(--chatui-fg-secondary);
  border-bottom: 1.5px solid var(--chatui-fg-secondary);
  transform: rotate(-45deg);
}
.tool-call-group[open] > .tool-call-group-summary .tool-call-chevron,
.tool-call-head.expanded .tool-call-chevron {
  transform: rotate(45deg);
}
.tool-call-inline-args,
.tool-call-result-preview {
  color: var(--chatui-fg-secondary);
  min-width: 0;
}
.tool-call-inline-args {
  font-family: var(--chatui-font-family-mono);
  font-size: 11px;
}
.tool-call-result-preview {
  flex: 0 2 auto;
  padding-inline-start: 7px;
  border-inline-start: 2px solid var(--chatui-border);
}
.tool-call-think {
  margin: 7px 8px 7px 0;
}
.tool-call-detail {
  display: grid;
  gap: 6px;
  padding: 9px 10px 10px;
  border-top: 1px solid var(--chatui-border);
  min-width: 0;
}
.tool-call-detail-label {
  font-weight: 600;
  color: var(--chatui-fg);
}
.tool-call-args,
.tool-call-output {
  box-sizing: border-box;
  min-width: 0;
  border-radius: 5px;
  background: var(--chatui-bg-code);
  margin: 0;
  padding: 8px 10px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.tool-call-args {
  font: 11px/1.55 var(--chatui-font-family-mono);
  white-space: pre-wrap;
  max-height: min(200px, 35vh);
}
.tool-call-result {
  min-width: 0;
}
.tool-call-result-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 6px;
}
.tool-call-result-top:empty {
  display: none;
}
.tool-call-output {
  max-height: min(360px, 50vh);
  line-height: 1.5;
}
.tool-call-output :deep(.inline-image-thumb) {
  max-width: min(100%, 240px);
}
.tool-call-output :deep(.md-content p) {
  white-space: pre-wrap;
}
.tool-call-name-built-in {
  font-family: inherit;
}
.tool-call-raw {
  min-width: 0;
}
.tool-call-raw > summary {
  color: var(--chatui-fg-secondary);
  cursor: pointer;
}
.tool-call-raw[open] > summary {
  margin-bottom: 6px;
}
.tool-call-terminal {
  font-family: var(--chatui-font-family-mono);
}
.tool-call-terminal :deep(.tool-result-content + .tool-result-content) {
  margin-top: 6px;
}

.tool-call-empty {
  color: var(--chatui-fg-secondary);
  margin: 0;
}
@media (prefers-reduced-motion: reduce) {
  .tool-call-status[data-status="toolRunning"]::before { animation: none; }
}

/* Think toggle */
.think-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  font-size: 11px;
  font-weight: 600;
  color: var(--chatui-think-fg);
  cursor: pointer;
  user-select: none;
  border-radius: 4px;
  background: var(--chatui-think-bg);
  border: 1px solid var(--chatui-think-border);
  transition: all 0.15s ease;
  white-space: nowrap;
}
.think-toggle:hover {
  background: rgba(124, 58, 237, 0.18);
}
@keyframes think-live-pulse {
  0%, 100% { opacity: 0.3; }
  50%      { opacity: 1; }
}
/* Archived (历史快照) */
.msg-row.archived { opacity: 0.55; }
.msg-row.archived .msg-bubble,
.msg-row.archived .tool-call-group {
  filter: grayscale(0.6);
  border-left: 3px solid #cbd5e1;
}
.msg-row.archived:hover { opacity: 0.85; }
.msg-archived-tag {
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
  background: #f1f5f9;
  border: 1px solid #cbd5e1;
  padding: 1px 6px;
  border-radius: 3px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

/* Command (指令型回调) — 不进入 LLM 上下文，仅作为旁路记录展示 */
.msg-row.command .msg-bubble,
.msg-row.command .tool-call-group {
  border-left: 3px solid #818cf8;
}
.msg-row.command .msg-bubble.ai,
.msg-row.command .msg-bubble.tool,
.msg-row.command .tool-call-group {
  background: rgba(99, 102, 241, 0.06);
}
.msg-kind-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 3px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.msg-kind-command {
  color: #4338ca;
  background: #e0e7ff;
  border: 1px solid #c7d2fe;
}

/* Exception (异常记录) — 标红警示 */
.msg-row.exception .msg-bubble,
.msg-row.exception .tool-call-group {
  border-left: 3px solid #f87171;
}
.msg-row.exception .msg-bubble.ai,
.msg-row.exception .msg-bubble.tool,
.msg-row.exception .tool-call-group {
  background: rgba(239, 68, 68, 0.06);
}
.msg-kind-exception {
  color: #b91c1c;
  background: #fee2e2;
  border: 1px solid #fca5a5;
}

/* Thinking indicator */
.chatui-thinking {
  color: var(--chatui-fg-secondary);
}
</style>
