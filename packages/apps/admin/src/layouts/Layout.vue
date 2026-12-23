<script setup lang="ts">
import { computed, nextTick, ref, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '@/shared/api'
import { store } from '@/shared/store'
import { mcpManager } from '@/managers/mcpManager'
import { skillsManager } from '@/managers/skillsManager'
import { settingsManager } from '@/managers/settingsManager'
import { fetchLatestRelease, compareSemver } from '@sbot/shared'
import { useResponsive } from '../composables/useResponsive'
import { desktopSettingsTheme } from '@/shared/desktopSettings'

const { t } = useI18n()
const route = useRoute()
const { isMobile } = useResponsive()
const sidebarOpen = ref(false)
const sidebarToggleButton = ref<HTMLButtonElement>()
const sidebarNav = ref<HTMLElement>()

// Desktop sidebar: collapse + resize (persisted to localStorage)
const SIDEBAR_MIN = 140
const SIDEBAR_MAX = 360
const SIDEBAR_DEFAULT = 248
const sidebarCollapsed = ref(localStorage.getItem('sbot-sidebar-collapsed') === '1')
const sidebarWidth = ref((() => {
  const v = parseInt(localStorage.getItem('sbot-sidebar-width') || '', 10)
  if (Number.isFinite(v) && v >= SIDEBAR_MIN && v <= SIDEBAR_MAX) return v
  return SIDEBAR_DEFAULT
})())
const sidebarExpanded = computed(() => isMobile.value ? sidebarOpen.value : !sidebarCollapsed.value)
const sidebarToggleLabel = computed(() => t(sidebarExpanded.value ? 'nav.sidebar_collapse' : 'nav.sidebar_expand'))

function toggleSidebar() {
  if (isMobile.value) {
    if (sidebarOpen.value) {
      closeMobileSidebar()
    } else {
      sidebarOpen.value = true
      nextTick(() => sidebarNav.value?.focus({ preventScroll: true }))
    }
    return
  }

  sidebarCollapsed.value = !sidebarCollapsed.value
  localStorage.setItem('sbot-sidebar-collapsed', sidebarCollapsed.value ? '1' : '0')
}

function closeMobileSidebar() {
  if (!sidebarOpen.value) return
  sidebarOpen.value = false
  nextTick(() => sidebarToggleButton.value?.focus({ preventScroll: true }))
}

watch(isMobile, mobile => {
  if (!mobile) closeMobileSidebar()
})

let resizing = false
function onResizeStart(e: MouseEvent) {
  if (isMobile.value || sidebarCollapsed.value) return
  e.preventDefault()
  resizing = true
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', onResizeEnd)
}
function onResizeMove(e: MouseEvent) {
  if (!resizing) return
  const w = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, e.clientX))
  sidebarWidth.value = w
}
function onResizeEnd() {
  if (!resizing) return
  resizing = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('mousemove', onResizeMove)
  window.removeEventListener('mouseup', onResizeEnd)
  localStorage.setItem('sbot-sidebar-width', String(sidebarWidth.value))
}

const menuGroups = [
  {
    id: 'basics',
    label: 'nav.group_basics',
    items: [
      { label: 'nav.settings', key: 'settings', icon: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4' },
      { label: 'nav.feishu', key: 'feishu', icon: 'm3 11 17-7-5 16-4-7-8-2Zm8 2 9-9' },
    ],
  },
  {
    id: 'chat',
    label: 'nav.chat',
    items: [
      { label: 'nav.channels', key: 'channels', icon: 'M20 11.5a6.5 6.5 0 0 1-6.5 6.5H9l-5 3v-6a6.5 6.5 0 0 1 5-10h4.5a6.5 6.5 0 0 1 6.5 6.5ZM8 10h8m-8 4h5' },
      { label: 'nav.session_profiles', key: 'session-profiles', icon: 'M9 10h8m-8 4h8m-8 4h5M6 7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2ZM15 2H5a2 2 0 0 0-2 2v13' },
    ],
  },
  {
    id: 'models',
    label: 'nav.group_models',
    items: [
      { label: 'nav.models', key: 'models', icon: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5' },
    ],
  },
  {
    id: 'agents',
    label: 'nav.group_agents',
    items: [
      { label: 'nav.agents', key: 'agents', icon: 'M12 3v4m-2-4h4M7 7h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Zm2 5v1m6-1v1m-5 3h4' },
    ],
  },
  {
    id: 'storage',
    label: 'nav.group_storage',
    items: [
      { label: 'nav.savers', key: 'savers', icon: 'M20 6c0 1.7-3.6 3-8 3S4 7.7 4 6s3.6-3 8-3 8 1.3 8 3ZM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3' },
    ],
  },
  {
    id: 'tools',
    label: 'nav.group_tools',
    items: [
      { label: 'nav.mcp', key: 'mcp', icon: 'M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4' },
      { label: 'nav.skills', key: 'skills', icon: 'm12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2Z' },
    ],
  },
  {
    id: 'tasks',
    label: 'nav.group_tasks',
    items: [
      { label: 'nav.agenda_profiles', key: 'agenda-profiles', icon: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm3-2v4m8-4v4M4 10h16m-11 5 2 2 4-4' },
      { label: 'nav.memory_profiles', key: 'memory-profiles', icon: 'M6 4h12v16l-6-4-6 4V4Zm3 4h6m-6 3h6' },
    ],
  },
  {
    id: 'monitor',
    label: 'nav.group_monitor',
    items: [
      { label: 'nav.token_usage', key: 'token-usage', icon: 'M4 4v16h16m-12-4v-4m5 4V7m5 9v-6' },
    ],
  },
  {
    id: 'system',
    label: 'nav.group_system',
    items: [
      { label: 'nav.explorer', key: 'explorer', icon: 'M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6Z' },
      { label: 'nav.logs', key: 'logs', icon: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6' },
      { label: 'nav.about', key: 'about', icon: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 0v4m0-8h.01' },
    ],
  },
]

const COLLAPSED_GROUPS_KEY = 'sbot-sidebar-collapsed-groups'
const collapsedGroups = ref(new Set<string>())
try {
  const savedGroups: unknown = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) ?? '[]')
  if (Array.isArray(savedGroups)) {
    collapsedGroups.value = new Set(savedGroups.filter((id): id is string => typeof id === 'string'))
  }
} catch {
  // Invalid saved preferences leave all groups expanded.
}

function toggleGroup(id: string) {
  if (collapsedGroups.value.has(id)) collapsedGroups.value.delete(id)
  else collapsedGroups.value.add(id)
  localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...collapsedGroups.value]))
}

watch(() => route.name, (name) => {
  closeMobileSidebar()
  const activeGroup = menuGroups.find(group => group.items.some(item => item.key === name))
  if (activeGroup && collapsedGroups.value.has(activeGroup.id)) toggleGroup(activeGroup.id)
}, { immediate: true })

const hasUpdate = ref(false)

async function checkUpdate(currentVersion: string) {
  const data = await fetchLatestRelease()
  if (!data) return
  const latest = data.tag || ''
  if (latest && compareSemver(currentVersion, latest) < 0) hasUpdate.value = true
}

// Initial load
async function init() {
  try {
    const [, , , aboutRes, sessionsRes] = await Promise.all([
      settingsManager.refresh(),
      mcpManager.ensure(),
      skillsManager.ensure(),
      apiFetch('/api/about'),
      apiFetch('/api/profiles'),
    ])
    // Convert sessions array to Record<id, SessionConfig>
    const sessionsArr: any[] = sessionsRes.data || []
    const sessionsMap: Record<string, any> = {}
    for (const s of sessionsArr) {
      const { id, ...rest } = s
      sessionsMap[id] = rest
    }
    store.sessions = sessionsMap
    if (aboutRes.data?.version) checkUpdate(aboutRes.data.version)
  } catch (_) {}
}

init()

onUnmounted(onResizeEnd)
</script>

<template>
  <div
    class="settings-layout"
    :class="{ 'settings-sidebar-collapsed': !desktopSettingsTheme && !isMobile && sidebarCollapsed }"
    :style="{ '--settings-sidebar-width': `${sidebarWidth}px` }"
    @keydown.esc="closeMobileSidebar"
  >
    <Teleport v-if="!desktopSettingsTheme" to="#admin-sidebar-toggle-slot" :disabled="!isMobile">
      <button
        ref="sidebarToggleButton"
        type="button"
        class="settings-sidebar-toggle"
        :class="{ 'settings-sidebar-toggle-edge': !isMobile }"
        :aria-expanded="sidebarExpanded"
        :aria-label="sidebarToggleLabel"
        :title="sidebarToggleLabel"
        aria-controls="settings-sidebar"
        @click="toggleSidebar"
        @keydown.esc="closeMobileSidebar"
      >
        <svg v-if="isMobile" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2.75" y="3.5" width="14.5" height="13" rx="2"/>
          <path d="M7.25 3.5v13"/>
          <path :d="sidebarExpanded ? 'm13.25 8-2 2 2 2' : 'm11.25 8 2 2-2 2'"/>
        </svg>
        <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path :d="sidebarExpanded ? 'm15 6-6 6 6 6' : 'm9 6 6 6-6 6'"/>
        </svg>
      </button>
    </Teleport>
    <div v-if="isMobile && sidebarOpen" class="sidebar-overlay" @click="closeMobileSidebar"></div>
    <nav
      v-if="!desktopSettingsTheme"
      v-show="isMobile || !sidebarCollapsed"
      ref="sidebarNav"
      id="settings-sidebar"
      class="sidebar"
      tabindex="-1"
      :aria-label="t('nav.settings_menu')"
      :inert="isMobile && !sidebarOpen"
      :class="{ 'sidebar-open': sidebarOpen, 'sidebar-mobile': isMobile }"
    >
      <div class="sidebar-links">
        <div v-for="group in menuGroups" :key="group.id" class="settings-menu-group">
          <button
            type="button"
            class="settings-group-toggle"
            :aria-expanded="!collapsedGroups.has(group.id)"
            :aria-controls="`settings-group-${group.id}`"
            @click="toggleGroup(group.id)"
          >
            {{ t(group.label) }}
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div v-show="!collapsedGroups.has(group.id)" :id="`settings-group-${group.id}`" class="settings-group-links">
            <RouterLink
              v-for="item in group.items"
              :key="item.key"
              class="sidebar-item"
              :to="{ name: item.key }"
              exact-active-class="active"
              @click="closeMobileSidebar"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="item.icon"/></svg>
              <span class="sidebar-item-label">{{ t(item.label) }}</span>
              <span v-if="item.key === 'about' && hasUpdate" class="update-dot"></span>
            </RouterLink>
          </div>
        </div>
      </div>
      <div v-if="!isMobile" class="sidebar-resize-handle" @mousedown="onResizeStart"></div>
    </nav>
    <main class="main-content">
      <div class="settings-content">
        <RouterView />
      </div>
    </main>
  </div>
</template>

<style>
.settings-layout {
  --settings-sidebar-size: var(--settings-sidebar-width);
  position: relative;
  display: flex;
  height: 100%;
  overflow: hidden;
}
.settings-sidebar-toggle {
  position: relative;
  display: grid;
  min-width: 34px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--sui-radius-md);
  background: transparent;
  color: var(--sui-fg-secondary);
  cursor: pointer;
  transition: background var(--sui-transition-fast), color var(--sui-transition-fast);
}
.settings-sidebar-toggle:not(.settings-sidebar-toggle-edge)::before {
  content: '';
  position: absolute;
  inset-block: 8px;
  inset-inline-start: 0;
  width: 1px;
  background: var(--sui-border-strong);
}
.settings-sidebar-toggle-edge {
  position: absolute;
  inset-block-start: 12px;
  inset-inline-start: calc(var(--settings-sidebar-size) - 13px);
  z-index: 11;
  min-width: 0;
  width: 26px;
  height: 26px;
  border: 1px solid var(--sui-border);
  border-radius: 50%;
  background: var(--sui-bg);
}
.settings-sidebar-collapsed {
  --settings-sidebar-size: 36px;
  padding-inline-start: var(--settings-sidebar-size);
}
.settings-sidebar-toggle:hover {
  background: var(--sui-bg-hover);
  color: var(--sui-fg);
}
.settings-sidebar-toggle:focus-visible,
.settings-group-toggle:focus-visible,
.settings-layout .sidebar-item:focus-visible {
  outline: 2px solid var(--sui-primary);
  outline-offset: -2px;
}
.sidebar {
  width: var(--settings-sidebar-size);
  border-inline-end: 1px solid var(--sui-border);
  background: var(--sui-bg-subtle);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
.sidebar-links {
  min-height: 0;
  padding: 10px 12px 14px;
  overflow: auto;
  scrollbar-width: thin;
}
.settings-menu-group + .settings-menu-group {
  margin-top: 8px;
}
.settings-group-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sui-sp-2);
  width: 100%;
  min-height: 28px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--sui-radius-md);
  background: transparent;
  color: var(--sui-fg-muted);
  font: inherit;
  font-size: var(--sui-fs-sm);
  font-weight: 600;
  text-align: start;
  cursor: pointer;
  transition: background var(--sui-transition-fast), color var(--sui-transition-fast);
}
.settings-group-toggle:hover { background: var(--sui-bg-hover); color: var(--sui-fg); }
.settings-group-toggle svg { flex-shrink: 0; transition: transform var(--sui-transition-fast); }
.settings-group-toggle[aria-expanded='false'] svg { transform: rotate(-90deg); }
.settings-group-links { display: grid; gap: 2px; margin-top: 2px; }
.sidebar-resize-handle {
  position: absolute;
  inset-block: 0;
  inset-inline-end: 0;
  width: 4px;
  cursor: col-resize;
  z-index: 10;
  background: transparent;
  transition: background var(--sui-transition-fast);
}
.sidebar-resize-handle:hover,
.sidebar-resize-handle:active {
  background: var(--sui-primary);
  opacity: 0.4;
}
.sidebar-item {
  min-height: 34px;
  padding: 6px 10px;
  border-radius: var(--sui-radius-md);
  font-size: var(--sui-fs-md);
  color: var(--sui-fg-secondary);
  cursor: pointer;
  transition: background var(--sui-transition-fast), color var(--sui-transition-fast);
  user-select: none;
  text-decoration: none;
  display: flex;
  align-items: center;
  gap: 9px;
}
.sidebar-item svg { flex-shrink: 0; }
.sidebar-item-label { overflow-wrap: anywhere; }
.sidebar-item:hover { background: var(--sui-bg-hover); color: var(--sui-fg); }
.sidebar-item.active {
  background: var(--sui-bg-active);
  color: var(--sui-fg);
  font-weight: 600;
}
.sidebar-item.active svg { color: var(--sui-primary); }
.update-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--sui-error);
  flex-shrink: 0;
  margin-left: auto;
}
.main-content {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--sui-bg);
}
.settings-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* ===== Tables (used by view-level data tables) ===== */
table { width: 100%; border-collapse: collapse; font-size: var(--sui-fs-md); }
table th, table td {
  padding: var(--sui-sp-4) var(--sui-sp-5);
  text-align: left;
  border-bottom: 1px solid var(--sui-border);
}
table th {
  font-weight: 600;
  color: var(--sui-fg-muted);
  background: var(--sui-bg-subtle);
  font-size: var(--sui-fs-sm);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
table tr:hover td { background: var(--sui-bg-subtle); }
.ops-cell { display: inline-flex; gap: var(--sui-sp-2); align-items: center; white-space: nowrap; }

/* ===== Check items (used by McpView) ===== */
.check-row { display: flex; flex-wrap: wrap; gap: var(--sui-sp-3); }
.check-item {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: var(--sui-sp-1) var(--sui-sp-4);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-md);
  cursor: pointer;
  font-size: var(--sui-fs-md);
  background: var(--sui-bg-subtle);
  user-select: none;
}
.check-item:hover { background: var(--sui-bg-hover); }
.check-item input[type=checkbox] { cursor: pointer; }

/* ===== MCP Tools Viewer (used by McpToolsModal + mcpSchema.ts v-html) ===== */
.tools-loading { text-align: center; color: var(--sui-fg-disabled); padding: 40px 0; font-size: var(--sui-fs-lg); }
.tools-count { font-size: var(--sui-fs-sm); color: var(--sui-fg-disabled); font-weight: 400; margin-left: var(--sui-sp-3); }
.tools-list { list-style: none; margin: 0; padding: 0; }
.tools-list li { padding: var(--sui-sp-5) var(--sui-sp-8); border-bottom: 1px solid var(--sui-border); }
.tools-list li:last-child { border-bottom: none; }
.tools-list li:hover { background: var(--sui-bg-subtle); }
.tool-header { display: flex; align-items: center; gap: var(--sui-sp-3); }
.tool-header .tool-name { flex: 1; }
.tool-name { font-size: var(--sui-fs-md); font-weight: 600; color: var(--sui-fg); font-family: var(--sui-font-mono); cursor: pointer; user-select: none; }
.tool-name::before { content: '\25B6'; font-size: 9px; margin-right: var(--sui-sp-2); color: var(--sui-fg-disabled); display: inline-block; transition: transform var(--sui-transition-base); }
.tool-name.expanded::before { transform: rotate(90deg); }
.tools-approve-bar { display: flex; align-items: center; gap: var(--sui-sp-4); padding: var(--sui-sp-3) var(--sui-sp-8); border-bottom: 1px solid var(--sui-border); background: var(--sui-bg-subtle); }
.tools-approve-label { font-size: var(--sui-fs-sm); color: var(--sui-fg-muted); flex: 1; }
.auto-approve-switch { display: flex; align-items: center; gap: var(--sui-sp-2); cursor: pointer; flex-shrink: 0; }
.auto-approve-switch input[type=checkbox] { display: none; }
.switch-track { position: relative; display: inline-block; width: 28px; height: 16px; border-radius: var(--sui-radius-lg); background: var(--sui-neutral-mid); transition: background var(--sui-transition-slow); flex-shrink: 0; }
.switch-track::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--sui-bg); transition: transform var(--sui-transition-slow); }
.auto-approve-switch input:checked + .switch-track { background: var(--sui-primary); }
.auto-approve-switch input:checked + .switch-track::after { transform: translateX(12px); }
.switch-label { font-size: var(--sui-fs-xs); color: var(--sui-fg-disabled); white-space: nowrap; }
.tool-desc { font-size: var(--sui-fs-sm); color: var(--sui-fg-muted); margin-top: 3px; line-height: 1.5; }
.tool-params { display: none; margin-top: var(--sui-sp-3); border-left: 2px solid var(--sui-border); padding-left: var(--sui-sp-5); }
.tool-params.show { display: block; }
.tool-param { padding: 5px 0; font-size: var(--sui-fs-sm); line-height: 1.5; }
.tool-param + .tool-param { border-top: 1px solid var(--sui-bg-soft); }
.param-name { font-family: var(--sui-font-mono); font-weight: 600; color: var(--sui-fg); }
.param-type { color: var(--sui-violet); font-size: var(--sui-fs-xs); margin-left: var(--sui-sp-1); }
.param-required { color: var(--sui-error); font-size: var(--sui-fs-xxs); font-weight: 600; margin-left: var(--sui-sp-1); }
.param-desc { color: var(--sui-fg-muted); margin-top: 1px; }
.param-enum { color: var(--sui-cyan); font-size: var(--sui-fs-xs); font-family: var(--sui-font-mono); }
.param-default { color: var(--sui-fg-disabled); font-size: var(--sui-fs-xs); }
.tool-no-params { font-size: var(--sui-fs-sm); color: var(--sui-fg-disabled); font-style: italic; padding: var(--sui-sp-1) 0; }

/* ===== Sub-agent (used by AgentModal/AgentsView) ===== */
.sub-agent-item {
  padding: var(--sui-sp-3) var(--sui-sp-5);
  margin-bottom: var(--sui-sp-3);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-md);
  background: var(--sui-bg-subtle);
}
.sub-agent-item-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sub-agent-item-name { font-size: var(--sui-fs-md); font-weight: 500; font-family: var(--sui-font-mono); }
.sub-agent-item-desc { font-size: var(--sui-fs-xs); color: var(--sui-fg-muted); margin-top: 3px; }

/* ===== Chat (input bar + stop bar — used by ChatPanel) ===== */
.chat-stop-bar {
  display: flex;
  justify-content: center;
  padding: var(--sui-sp-1) var(--sui-sp-5);
  flex-shrink: 0;
}
.chat-input-bar {
  display: flex;
  gap: var(--sui-sp-3);
  padding: var(--sui-sp-5) var(--sui-sp-7);
  border-top: 1px solid var(--sui-border);
  background: var(--sui-bg-page);
  flex-shrink: 0;
}
.chat-input-bar .rich-input {
  flex: 1;
  padding: var(--sui-sp-3) var(--sui-sp-5);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-lg);
  font-size: var(--sui-fs-md);
  max-height: 200px;
  outline: none;
  font-family: inherit;
  line-height: 1.5;
  background: var(--sui-bg);
  color: var(--sui-fg);
}
.chat-input-bar .rich-input:focus-within { border-color: var(--sui-fg); }

/* ===== Markdown content (used by AboutView via v-html) ===== */
.md-content { white-space: normal; line-height: 1.65; }
.md-content p { margin: 0 0 var(--sui-sp-3); }
.md-content p:last-child { margin-bottom: 0; }
.md-content h1, .md-content h2, .md-content h3, .md-content h4 { margin: var(--sui-sp-4) 0 5px; font-weight: 700; line-height: 1.3; }
.md-content h1 { font-size: 1.2em; }
.md-content h2 { font-size: 1.1em; }
.md-content h3 { font-size: 1em; }
.md-content ul, .md-content ol { margin: 0 0 var(--sui-sp-3); padding-left: var(--sui-sp-8); }
.md-content li { margin-bottom: 2px; }
.md-content pre { background: rgba(0,0,0,0.06); border-radius: 5px; padding: var(--sui-sp-3) var(--sui-sp-4); overflow-x: auto; margin: var(--sui-sp-2) 0; }
.md-content code { font-family: var(--sui-font-mono); font-size: var(--sui-fs-sm); background: rgba(0,0,0,0.06); padding: 1px var(--sui-sp-1); border-radius: 3px; }
.md-content pre code { background: none; padding: 0; font-size: var(--sui-fs-xs); }
.md-content blockquote { border-left: 3px solid var(--sui-border-strong); margin: var(--sui-sp-2) 0; padding: 3px var(--sui-sp-4); color: var(--sui-fg-muted); }
.md-content strong { font-weight: 700; }
.md-content em { font-style: italic; }
.md-content a { color: inherit; text-decoration: underline; }
.md-content hr { border: none; border-top: 1px solid var(--sui-border); margin: var(--sui-sp-4) 0; }
.md-content table { margin: var(--sui-sp-2) 0; font-size: var(--sui-fs-sm); }
.md-content table th, .md-content table td { padding: var(--sui-sp-1) var(--sui-sp-3); border: 1px solid var(--sui-border); }
.md-content table th { background: var(--sui-bg-soft); font-weight: 600; }

/* ===== Sidebar overlay ===== */
.sidebar-overlay {
  position: absolute;
  inset: 0;
  background: var(--sui-mask-soft);
  z-index: 99;
}

/* ===== Mobile Card List (shared across all table views) ===== */
.card-list {
  display: flex;
  flex-direction: column;
  gap: var(--sui-sp-3);
}
.mobile-card {
  background: var(--sui-bg);
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-lg);
  padding: var(--sui-sp-5);
}
.mobile-card-header {
  font-weight: 600;
  font-size: var(--sui-fs-lg);
  margin-bottom: var(--sui-sp-3);
}
.mobile-card-fields {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--sui-sp-1) var(--sui-sp-4);
  font-size: var(--sui-fs-md);
  margin-bottom: var(--sui-sp-4);
}
.mobile-card-label {
  color: var(--sui-fg-disabled);
  font-size: var(--sui-fs-sm);
}
.mobile-card-value {
  color: var(--sui-fg);
  overflow: hidden;
  text-overflow: ellipsis;
}
.mobile-card-ops {
  display: flex;
  gap: var(--sui-sp-2);
  flex-wrap: wrap;
}
.mobile-card-empty {
  text-align: center;
  color: var(--sui-fg-disabled);
  padding: var(--sui-sp-8);
}

@media (max-width: 768px) {
  /* Sidebar drawer */
  .settings-layout { --settings-sidebar-size: min(248px, 82vw); }
  .settings-sidebar-toggle { min-width: 36px; }
  .sidebar-mobile {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 100;
    transform: translateX(-100%);
    transition: transform 0.25s ease;
    box-shadow: 2px 0 8px rgba(0,0,0,0.1);
  }
  .sidebar-mobile.sidebar-open { transform: translateX(0); }
  .sidebar-mobile .sidebar-item { min-height: 38px; }

  .main-content { padding: 0 !important; }
  table { font-size: var(--sui-fs-md); }
  .ops-cell { gap: var(--sui-sp-1); }
}

@media (prefers-reduced-motion: reduce) {
  .sidebar-mobile,
  .settings-sidebar-toggle,
  .settings-group-toggle,
  .settings-group-links .sidebar-item,
  .settings-group-toggle svg { transition: none; }
}

/* ===== Dark-only fine-tuning that tokens can't express ===== */
html[data-theme="dark"] .md-content pre { background: rgba(255,255,255,0.06); }
html[data-theme="dark"] .md-content code { background: rgba(255,255,255,0.08); }
</style>
