<script setup lang="ts">
import { computed, ref } from 'vue'
import GeneralPage from './pages/GeneralPage.vue'
import ModelsPage from './pages/ModelsPage.vue'
import AboutPage from './pages/AboutPage.vue'
import RemotePage from './pages/RemotePage.vue'
import AdminPage from './pages/AdminPage.vue'

type PageKey = 'general' | 'models' | 'remote' | 'about' | 'channels' | 'skills' | 'mcp' | 'agents'

const props = defineProps<{ initialPage?: PageKey; backendReady: boolean }>()

const NAV: Array<{ key: PageKey; label: string; desc: string }> = [
  { key: 'general', label: '常规', desc: '外观与基础行为' },
  { key: 'models', label: '模型', desc: 'LLM 模型接入' },
  { key: 'channels', label: '频道管理', desc: '配置频道、会话与用户' },
  { key: 'skills', label: '技能管理', desc: '查看和管理技能' },
  { key: 'mcp', label: '工具管理', desc: '配置 MCP 服务和工具审批' },
  { key: 'agents', label: '智能体管理', desc: '配置智能体及其模型、技能和工具' },
  { key: 'remote', label: '远程连接', desc: '允许同一局域网的 App 连接此电脑' },
  { key: 'about', label: '关于', desc: '版本与诊断' },
]

const active = ref<PageKey>(props.initialPage ?? 'general')
const visibleNav = computed(() => NAV.filter(({ key }) =>
  props.backendReady || key === 'about',
))
const activeInfo = computed(() => NAV.find(n => n.key === active.value) ?? NAV[0])
const adminSection = computed(() => {
  const page = active.value
  if (page === 'channels' || page === 'skills' || page === 'mcp' || page === 'agents') return page
})
const modelsRevision = ref(0)
</script>

<template>
  <div class="settings-app">
    <aside class="nav">
      <button
        v-for="item in visibleNav"
        :key="item.key"
        class="nav-item"
        :class="{ active: active === item.key }"
        type="button"
        @click="active = item.key"
      >
        {{ item.label }}
      </button>
    </aside>

    <main class="content">
      <header class="content-head">
        <h3>{{ activeInfo.label }}</h3>
        <p>{{ activeInfo.desc }}</p>
      </header>
      <div class="pages" :class="{ embedded: adminSection }">
        <template v-if="backendReady">
          <GeneralPage v-show="active === 'general'" />
          <RemotePage v-if="active === 'remote'" />
          <ModelsPage v-show="active === 'models'" :key="modelsRevision" />
          <AdminPage
            v-if="adminSection"
            :key="adminSection"
            :section="adminSection"
            :title="activeInfo.label"
            @settings-changed="modelsRevision++"
          />
        </template>
        <AboutPage v-if="active === 'about'" />
      </div>
    </main>
  </div>
</template>

<style scoped>
.settings-app {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  color: var(--sui-fg, #1f2328);
}
.nav {
  width: 160px;
  flex-shrink: 0;
  padding: 12px 10px;
  border-right: 1px solid var(--sui-border, #e5e7eb);
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
}
.nav-item {
  padding: 7px 12px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font-size: 13px;
}
.nav-item:hover {
  background: var(--sui-bg-hover, #ececee);
}
.nav-item.active {
  background: var(--sui-bg-active, #e0e2e6);
  font-weight: 600;
}
.content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.content-head {
  flex-shrink: 0;
  padding: 18px 24px 10px;
}
.content-head h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--sui-fg, #1f2328);
}
.content-head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--sui-fg-muted, #8a8f98);
}
.pages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.pages.embedded {
  overflow: hidden;
}
</style>
