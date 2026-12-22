<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { SButton, SCard, SInput, SPageContent, SPageToolbar } from '@qingfeng346/ui-kit'

const roles = ['app', 'user'] as const
const userFields = ['user_email', 'user_employee', 'user_phone'] as const
const actions = ['chats', 'users', 'get_group', 'get_user', ...userFields, 'text', 'file'] as const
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
const busy = ref(false)
const error = ref('')

const features = ref<Features>({ app: [], user: [], refresh: false })
const needsSecret = computed(() => appId.value.trim() !== status.value?.appId)
const editing = computed(() => !status.value?.appId || editingApp.value)

const selectedFeatures = computed(() => choosing.value ? features.value : status.value?.features ?? features.value)

const isUserField = (action: Action) => userFields.some(field => field === action)

for (const role of roles) {
  watch(() => features.value[role].includes('get_user'), enabled => {
    if (!enabled) features.value[role] = features.value[role].filter(action => !isUserField(action))
  })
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

async function request<T>(suffix = '', method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'sbot-admin' }
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(`/api/feishu${suffix}`, {
    method,
    headers,
    signal,
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok || !result.success) throw new Error(result.message || `HTTP ${response.status}`)
  return result.data
}

async function run(action: () => Promise<void>) {
  busy.value = true
  error.value = ''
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
                <div v-if="choosing ? !isUserField(action) || selectedFeatures[role].includes('get_user') : selectedFeatures[role].includes(action)"
                  class="permission-feature" :class="{ 'user-field': isUserField(action) }">
                  <label>
                    <input v-if="choosing" v-model="features[role]" type="checkbox" :value="action" :disabled="busy"
                      :aria-describedby="selectedFeatures[role].includes(action) ? `feishu-scopes-${role}-${action}` : undefined">
                    {{ t('feishu.enable_' + (action === 'users' ? role + '_users' : action)) }}
                  </label>
                  <ul v-if="selectedFeatures[role].includes(action)" :id="`feishu-scopes-${role}-${action}`"
                    class="permission-scopes hint" :aria-label="t('feishu.required')">
                    <li v-for="scope in status.scopeMap[role][action]" :key="scope"><code>{{ scope }}</code></li>
                  </ul>
                </div>
              </template>
              <div v-if="role === 'user' && selectedFeatures.user.length && (choosing || selectedFeatures.refresh)" class="permission-feature">
                <label>
                  <input v-if="choosing" v-model="features.refresh" type="checkbox" :disabled="busy"
                    :aria-describedby="selectedFeatures.refresh ? 'feishu-scopes-refresh' : undefined">
                  {{ t('feishu.refresh') }}
                </label>
                <ul v-if="selectedFeatures.refresh" id="feishu-scopes-refresh" class="permission-scopes hint" :aria-label="t('feishu.required')">
                  <li><code>offline_access</code></li>
                </ul>
              </div>
              <p v-if="!selectedFeatures[role].length" class="hint">{{ t('feishu.disabled') }}</p>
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
        <p v-if="error" class="error" role="alert">{{ error }}</p>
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
.actions {
  display: flex;
  gap: var(--sui-sp-2);
  flex-wrap: wrap;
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
.user-field { padding-inline-start: 1.25rem; }
.permission-feature + .permission-feature:not(.user-field) {
  border-top: 1px solid var(--sui-border);
  padding-top: var(--sui-sp-2);
}
.permission-scopes {
  margin: 0.15rem 0 0;
  padding-inline-start: 1.25rem;
  list-style: none;
  font-size: 0.85em;
  overflow-wrap: anywhere;
}
.actions { margin-top: var(--sui-sp-3); }
.device-authorization { margin-top: var(--sui-sp-3); }
.hint { color: var(--sui-fg-muted); }
.error { color: var(--sui-error); }
</style>
