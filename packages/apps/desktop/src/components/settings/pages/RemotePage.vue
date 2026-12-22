<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { SButton, SCheckbox, SInput } from '@qingfeng346/ui-kit'
import { api } from '../../../lib/api'

type Status = { enabled: boolean; port: number; addresses: string[]; hasPassword: boolean; error: string }
const status = ref<Status>()
const enabled = ref(false)
const port = ref(5500)
const password = ref('')
const address = ref('')
const busy = ref(false)
const error = ref('')
const route = '/desktop/remote'

async function refresh(save = false) {
  busy.value = true
  error.value = ''
  try {
    const result = save
      ? await api.put<Status>(route, { enabled: enabled.value, port: Number(port.value), password: enabled.value ? password.value : '' })
      : await api.get<Status>(route)
    status.value = result
    error.value = result.error
    enabled.value = result.enabled
    port.value = result.port
    password.value = ''
    address.value = result.addresses[0] || ''
  } catch (e) { error.value = String(e) }
  finally { busy.value = false }
}

onMounted(() => refresh())
</script>

<template>
  <section class="remote">
    <p>仅在可信网络开启。HTTP 连接未加密，连接后可访问文件和终端。请使用独立密码。</p>
    <SCheckbox v-model:checked="enabled" label="允许局域网连接" />
    <template v-if="enabled">
      <label>服务端口<SInput v-model:value.number="port" type="number" /></label>
      <label>访问密码<SInput v-model:value="password" type="password" :placeholder="status?.hasPassword ? '留空保留原密码' : '至少 8 位'" /></label>
    </template>
    <div>
      <SButton :disabled="busy || !status" @click="refresh(true)">保存并应用</SButton>
      <SButton type="outline" :disabled="busy" @click="refresh()">刷新状态</SButton></div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="status?.enabled">
      <p v-if="!address">未找到局域网 IPv4 地址，请检查网络后刷新。</p>
      <template v-else>
        <label>当前连接地址
          <select v-model="address" :disabled="busy">
            <option v-for="ip in status.addresses" :key="ip" :value="ip">{{ ip }}:{{ status.port }}</option>
          </select>
        </label>
        <p>在 App 添加远程服务器，填写 IP 和端口，不勾选 HTTPS。连接时输入访问密码。</p>
      </template>
    </template>
    <p v-else-if="status">当前未开放远程连接</p>
  </section>
</template>

<style scoped>
.remote { padding: 14px 24px 24px; display: grid; gap: 14px; max-width: 440px; font-size: 14px; }
label { display: grid; gap: 6px; }
p { margin: 0; line-height: 1.6; opacity: .85; }
[role=alert] { color: #d74949; }
select { padding: 7px; border-radius: 6px; }
div { display: flex; gap: 10px; }
</style>
