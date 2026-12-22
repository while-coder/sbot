<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { SButton, SCard, SInput, SPageContent, SPageToolbar, STextarea } from '@qingfeng346/ui-kit'

const roles = ['app', 'user'] as const
const actions = ['chats', 'users', 'text', 'file'] as const
type Role = typeof roles[number]
type Action = typeof actions[number]
type Features = Record<Role, Action[]> & { refresh: boolean }
type Status = {
  appId: string | null
  authorization: { url: string; userCode: string } | null
  authorizationError: string | null
  account: { openId: string; name: string } | null
  scopeMap: Record<Role, Record<Action, string[]>>
  features: Features
}

const { t } = useI18n()
const status = ref<Status>()
const appId = ref('')
const appSecret = ref('')
const editingApp = ref(false)
const editingPermissions = ref(false)
const hasPermissions = computed(() => !!(status.value?.features.app.length || status.value?.features.user.length))
const choosing = computed(() => editingPermissions.value || !hasPermissions.value)
const receiveType = ref<'chat_id' | 'open_id'>('chat_id')
const receiveId = ref('')
const messageType = ref<'text' | 'file'>('text')
const message = ref('')
const attachment = ref<File>()
const fileInput = ref<HTMLInputElement>()
const busy = ref(false)
const error = ref('')
const sent = ref('')

const features = ref<Features>({ app: [], user: [], refresh: false })
const senderRole = ref<Role | ''>('')
const senders = computed(() => roles.filter(role => {
  const current = status.value
  return current && (role === 'app' || current.account) &&
    current.features[role].some(action => action === 'text' || action === 'file')
}))
const sendTypes = computed(() => senderRole.value
  ? status.value?.features[senderRole.value].filter(action => action === 'text' || action === 'file') ?? []
  : [])
const needsSecret = computed(() => appId.value.trim() !== status.value?.appId)
const editing = computed(() => !status.value?.appId || editingApp.value)

function permissions(role: Role) {
  const config = choosing.value ? features.value : status.value?.features
  if (!config || !status.value) return []
  const required = new Set(config[role].flatMap(action => status.value!.scopeMap[role][action]))
  if (role === 'user' && config.user.length && config.refresh) required.add('offline_access')
  return [...required]
}

function resetForm() {
  appId.value = status.value?.appId ?? ''
  appSecret.value = ''
  const saved = status.value?.features
  features.value = { app: [...(saved?.app ?? [])], user: [...(saved?.user ?? [])], refresh: saved?.refresh ?? false }
  editingApp.value = false
  editingPermissions.value = false
}

watch(() => features.value.user.length, count => {
  if (!count) features.value.refresh = false
})

watch(senders, available => {
  if (!senderRole.value || !available.includes(senderRole.value)) {
    senderRole.value = available.length === 1 ? available[0] : ''
  }
})

watch(() => senderRole.value === 'app' ? status.value?.appId : senderRole.value === 'user' ? status.value?.account?.openId : null, () => {
  receiveId.value = ''
  message.value = ''
  attachment.value = undefined
  if (fileInput.value) fileInput.value.value = ''
  sent.value = ''
})

watch(sendTypes, types => {
  if (!types.includes(messageType.value)) {
    messageType.value = types[0] === 'file' ? 'file' : 'text'
    attachment.value = undefined
  }
})

async function request<T>(suffix = '', method = 'GET', body?: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'sbot-admin' }
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json'
  const response = await fetch(`/api/feishu${suffix}`, {
    method,
    headers,
    signal,
    body: body instanceof FormData ? body : body && JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok || !result.success) throw new Error(result.message || `HTTP ${response.status}`)
  return result.data
}

async function run(action: () => Promise<void>) {
  busy.value = true
  error.value = ''
  sent.value = ''
  try {
    await action()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

onMounted(() => run(async () => {
  status.value = await request<Status>()
  resetForm()
}))

watch([busy, () => status.value?.authorization?.url], ([inProgress, url], _previous, onCleanup) => {
  if (inProgress || !url) return
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  async function poll() {
    try {
      const latest = await request<Status>('', 'GET', undefined, controller.signal)
      if (controller.signal.aborted || busy.value) return
      status.value = latest
      error.value = ''
    } catch (cause) {
      if (controller.signal.aborted || busy.value) return
      error.value = cause instanceof Error ? cause.message : String(cause)
    }
    if (status.value?.authorization?.url === url) timer = setTimeout(poll, 2000)
  }
  timer = setTimeout(poll, 2000)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})

function configure() {
  return run(async () => {
    status.value = await request<Status>('', 'PUT', { appId: appId.value, appSecret: appSecret.value })
    resetForm()
    attachment.value = undefined
  })
}

function applyPermissions() {
  return run(async () => {
    status.value = await request<Status>('/permissions', 'PUT', {
      appId: status.value?.appId,
      features: features.value,
    })
    resetForm()
    if (status.value.features.user.length && !status.value.account) {
      status.value = await request<Status>('/authorize', 'POST')
    }
  })
}

function authorize() {
  return run(async () => {
    status.value = await request<Status>('/authorize', 'POST')
  })
}

function cancelAuthorization() {
  return run(async () => {
    status.value = await request<Status>('/authorize', 'DELETE')
  })
}

function disconnect(clear: boolean) {
  return run(async () => {
    await request(clear ? '' : '/account', 'DELETE')
    status.value = await request<Status>()
    resetForm()
    attachment.value = undefined
  })
}

function selectFile(event: Event) {
  attachment.value = (event.target as HTMLInputElement).files?.[0]
}

function send() {
  if (!senderRole.value || !sendTypes.value.includes(messageType.value)) return
  const sender = senderRole.value === 'app' ? status.value?.appId : status.value?.account?.openId
  if (busy.value || !sender) return
  return run(async () => {
    const recipient = { sender, receiveType: receiveType.value, receiveId: receiveId.value.trim() }
    if (messageType.value === 'file') {
      const file = attachment.value
      if (!file?.size || file.size > 30 * 1024 * 1024) throw new Error(t('feishu.file_size'))
      const form = new FormData()
      for (const [key, value] of Object.entries(recipient)) form.set(key, value)
      form.set('file', file)
      await request('/files', 'POST', form)
      attachment.value = undefined
      if (fileInput.value) fileInput.value.value = ''
    } else {
      await request('/messages', 'POST', { ...recipient, text: message.value })
      message.value = ''
    }
    sent.value = t('feishu.sent')
  })
}
</script>

<template>
  <div class="feishu-page">
    <SPageToolbar :title="t('nav.feishu')" />
    <SPageContent>
      <div class="feishu-content">
        <SCard :title="t('feishu.account')">
          <template v-if="status">
            <div v-if="editing" class="compose-form">
              <SInput v-model:value="appId" aria-label="App ID" placeholder="App ID" :disabled="busy" />
              <SInput v-model:value="appSecret" type="password" aria-label="App Secret" :placeholder="needsSecret ? 'App Secret' : t('feishu.keep_secret')" autocomplete="off" :disabled="busy" />
            </div>
            <p v-else>App ID {{ status.appId }}</p>
            <p class="hint">{{ t('feishu.session_hint') }}</p>
            <div v-if="editing" class="actions">
              <SButton type="primary" :disabled="busy || !appId.trim() || (needsSecret && !appSecret.trim())" @click="configure">{{ t('feishu.save_app') }}</SButton>
              <SButton v-if="status.appId" type="outline" :disabled="busy" @click="resetForm">{{ t('common.cancel') }}</SButton>
            </div>
            <div v-else class="actions">
              <SButton type="outline" :disabled="busy || !!status.authorization || editingPermissions" @click="editingApp = true">{{ t('feishu.edit_app') }}</SButton>
              <SButton type="outline" :disabled="busy" @click="disconnect(true)">{{ t('feishu.clear') }}</SButton>
            </div>
          </template>
        </SCard>

        <SCard v-if="status && !editing" :title="t('feishu.permissions')">
          <div class="permissions">
            <section v-for="role in roles" :key="role">
              <strong>{{ t('feishu.role_' + role) }}</strong>
              <template v-for="action in actions" :key="action">
                <label v-if="choosing || status.features[role].includes(action)">
                  <input v-if="choosing" v-model="features[role]" type="checkbox" :value="action" :disabled="busy">
                  {{ t('feishu.enable_' + (action === 'users' ? role + '_users' : action)) }}
                </label>
              </template>
              <label v-if="role === 'user' && features.user.length && (choosing || status.features.refresh)">
                <input v-if="choosing" v-model="features.refresh" type="checkbox" :disabled="busy">
                {{ t('feishu.refresh') }}
              </label>
              <p v-if="permissions(role).length" class="hint">
                {{ t('feishu.required') }}
                <code v-for="scope in permissions(role)" :key="scope">{{ scope }}</code>
              </p>
              <p v-else class="hint">{{ t('feishu.disabled') }}</p>
            </section>
          </div>
          <p v-if="choosing" class="hint">{{ t('feishu.scopes') }}</p>
          <p class="hint">{{ t(features.user.length ? 'feishu.needs_user' : 'feishu.app_only') }}</p>
          <div v-if="choosing" class="actions">
            <SButton type="primary" :disabled="busy || !(features.app.length || features.user.length)" @click="applyPermissions">
              {{ t(features.user.length ? 'feishu.apply_permissions' : 'feishu.enable_app') }}
            </SButton>
            <SButton v-if="hasPermissions" type="outline" :disabled="busy" @click="resetForm">{{ t('common.cancel') }}</SButton>
          </div>
          <template v-else>
            <p v-if="status.account">{{ t('feishu.connected', { name: status.account.name, id: status.account.openId }) }}</p>
            <div class="actions">
              <SButton v-if="status.authorization" type="outline" :disabled="busy" @click="cancelAuthorization">{{ t('feishu.cancel_authorization') }}</SButton>
              <SButton v-else-if="status.features.user.length" type="primary" :disabled="busy" @click="authorize">
                {{ t(status.account ? 'feishu.reauthorize' : 'feishu.authorize') }}
              </SButton>
              <SButton v-if="status.account" type="outline" :disabled="busy" @click="disconnect(false)">{{ t('feishu.disconnect') }}</SButton>
              <SButton type="outline" :disabled="busy || !!status.authorization" @click="editingPermissions = true">{{ t('feishu.edit_permissions') }}</SButton>
            </div>
            <div v-if="status.authorization" class="device-authorization">
              <a :href="status.authorization.url" target="_blank" rel="noopener noreferrer">{{ t('feishu.open_authorization') }}</a>
              <p v-if="status.authorization.userCode">{{ t('feishu.device_code', { code: status.authorization.userCode }) }}</p>
              <p class="hint" role="status">{{ t('feishu.authorization_pending') }}</p>
            </div>
            <p v-if="status.authorizationError" class="error" role="alert">{{ status.authorizationError }}</p>
          </template>
        </SCard>

        <SCard v-if="status && !editing && !choosing && senders.length" :title="t('feishu.compose')">
          <div class="compose-form">
            <label for="feishu-sender">{{ t('feishu.sender') }}</label>
            <select id="feishu-sender" v-model="senderRole" :disabled="busy">
              <option disabled value="">{{ t('feishu.choose_sender') }}</option>
              <option v-for="role in senders" :key="role" :value="role">
                {{ t('feishu.role_' + role) }} · {{ role === 'app' ? status.appId : status.account?.name }}
              </option>
            </select>
            <template v-if="senderRole">
              <label for="feishu-recipient">{{ t('feishu.recipient') }}</label>
              <div class="recipient">
                <select id="feishu-recipient" v-model="receiveType" :disabled="busy" @change="receiveId = ''">
                  <option value="chat_id">{{ t('feishu.group') }}</option>
                  <option value="open_id">{{ t('feishu.user') }}</option>
                </select>
                <SInput v-model:value="receiveId" :aria-label="t('feishu.recipient_id')" :placeholder="receiveType === 'chat_id' ? 'oc_…' : 'ou_…'" :disabled="busy" />
              </div>
              <label for="feishu-type">{{ t('feishu.content_type') }}</label>
              <select id="feishu-type" v-model="messageType" :disabled="busy" @change="attachment = undefined">
                <option v-for="kind in sendTypes" :key="kind" :value="kind">{{ t('feishu.' + kind) }}</option>
              </select>
              <STextarea v-if="messageType === 'text'" v-model:value="message" :rows="5" :aria-label="t('feishu.text')" :disabled="busy" />
              <input v-else ref="fileInput" type="file" :aria-label="t('feishu.file')" :disabled="busy" @change="selectFile">
              <div class="actions">
                <SButton type="primary" :disabled="busy || !receiveId.trim() || (messageType === 'text' ? !message.trim() : !attachment)" @click="send">
                  {{ t('feishu.send') }}
                </SButton>
              </div>
            </template>
          </div>
        </SCard>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <p v-if="sent" role="status">{{ sent }}</p>
      </div>
    </SPageContent>
  </div>
</template>

<style scoped>
.feishu-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.feishu-content {
  display: grid;
  gap: var(--sui-sp-4);
  max-width: 48rem;
}
.compose-form {
  display: grid;
  gap: var(--sui-sp-2);
}
.recipient, .actions {
  display: flex;
  gap: var(--sui-sp-2);
  flex-wrap: wrap;
}
.recipient > :last-child { flex: 1; min-width: 10rem; }
.compose-form select {
  width: fit-content;
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-sm);
  padding: var(--sui-sp-2);
  color: inherit;
  background: var(--sui-bg);
  font: inherit;
}
.permissions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
  gap: var(--sui-sp-3);
  margin: var(--sui-sp-3) 0;
}
.permissions section {
  display: grid;
  align-content: start;
  gap: var(--sui-sp-2);
  padding: var(--sui-sp-3);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-sm);
}
.permissions label { display: flex; align-items: center; gap: var(--sui-sp-2); }
.permissions code { display: inline-block; margin-right: .5em; overflow-wrap: anywhere; }
.actions { margin-top: var(--sui-sp-3); }
.device-authorization { margin-top: var(--sui-sp-3); }
.hint { color: var(--sui-fg-muted); }
.error { color: var(--sui-error); }
</style>
