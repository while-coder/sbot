<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { toast } from '@qingfeng346/ui-kit'
import { DOCS_URL, DOCS_ZH_URL, GITHUB_RELEASES_URL, GITHUB_REPO_URL } from '@sbot/shared'
import { useTheme } from '@/composables/useTheme'
import { saveLocale } from '@/i18n'
import { mcpManager } from '@/managers/mcpManager'
import { settingsManager } from '@/managers/settingsManager'
import { apiFetch } from '@/shared/api'

const { t, locale } = useI18n()
const route = useRoute()
const { themeMode, setThemeMode } = useTheme()
const actions = ref<HTMLElement>()
const openMenu = ref<'help' | 'language' | 'theme' | null>(null)
const docsUrl = computed(() => locale.value === 'zh' ? DOCS_ZH_URL : DOCS_URL)

const languages = [
  { code: 'en', label: 'English' },
  { code: 'zh', label: '简体中文' },
]
const themes = ['light', 'dark', 'system'] as const

function toggleMenu(menu: NonNullable<typeof openMenu.value>) {
  openMenu.value = openMenu.value === menu ? null : menu
}

function closeMenu() {
  actions.value?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus()
  openMenu.value = null
}

function switchLocale(code: string) {
  locale.value = code
  saveLocale(code)
  closeMenu()
}

function switchTheme(mode: typeof themeMode.value) {
  setThemeMode(mode)
  closeMenu()
}

function closeOnOutsideClick(event: MouseEvent) {
  if (event.target instanceof Node && !actions.value?.contains(event.target)) openMenu.value = null
}

watch(() => route.path, () => { openMenu.value = null })
onMounted(() => document.addEventListener('click', closeOnOutsideClick))
onUnmounted(() => document.removeEventListener('click', closeOnOutsideClick))

async function reloadConfig() {
  try {
    await apiFetch('/api/reload', 'POST')
    await Promise.all([settingsManager.refresh(), mcpManager.ensure(true)])
    toast.show('success', t('nav.reload_success'))
  } catch (error) {
    toast.show('error', (error as Error).message)
  }
}
</script>

<template>
  <div ref="actions" class="header-actions" @keydown.esc="closeMenu">
    <div class="header-action">
      <button
        type="button"
        class="header-action-button"
        :title="t('nav.help')"
        :aria-label="t('nav.help')"
        :aria-expanded="openMenu === 'help'"
        aria-controls="admin-help-menu"
        @click="toggleMenu('help')"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.5 2.5 0 1 1 4 2c-1 .8-1.5 1.2-1.5 2.3M12 16.5h.01"/></svg>
      </button>
      <nav v-show="openMenu === 'help'" id="admin-help-menu" class="header-action-menu" :aria-label="t('nav.help')">
        <a :href="docsUrl" target="_blank" rel="noopener" class="header-action-option" @click="closeMenu">{{ t('nav.docs') }}</a>
        <a :href="GITHUB_RELEASES_URL" target="_blank" rel="noopener" class="header-action-option" @click="closeMenu">{{ t('nav.changelog') }}</a>
        <a :href="`${GITHUB_REPO_URL}/issues`" target="_blank" rel="noopener" class="header-action-option" @click="closeMenu">{{ t('nav.faq') }}</a>
        <a :href="GITHUB_REPO_URL" target="_blank" rel="noopener" class="header-action-option" @click="closeMenu">GitHub</a>
      </nav>
    </div>
    <div class="header-action">
      <button
        type="button"
        class="header-action-button"
        :title="t('nav.language')"
        :aria-label="t('nav.language')"
        :aria-expanded="openMenu === 'language'"
        aria-controls="admin-language-menu"
        @click="toggleMenu('language')"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z"/></svg>
      </button>
      <div v-show="openMenu === 'language'" id="admin-language-menu" class="header-action-menu">
        <button v-for="lang in languages" :key="lang.code" type="button" class="header-action-option" :aria-pressed="locale === lang.code" @click="switchLocale(lang.code)">{{ lang.label }}</button>
      </div>
    </div>
    <div class="header-action">
      <button
        type="button"
        class="header-action-button"
        :title="t('nav.theme')"
        :aria-label="t('nav.theme')"
        :aria-expanded="openMenu === 'theme'"
        aria-controls="admin-theme-menu"
        @click="toggleMenu('theme')"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/></svg>
      </button>
      <div v-show="openMenu === 'theme'" id="admin-theme-menu" class="header-action-menu">
        <button v-for="mode in themes" :key="mode" type="button" class="header-action-option" :aria-pressed="themeMode === mode" @click="switchTheme(mode)">{{ t(`nav.theme_${mode}`) }}</button>
      </div>
    </div>
    <button type="button" class="header-action-button" :title="t('nav.reload')" :aria-label="t('nav.reload')" @click="reloadConfig">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
    </button>
  </div>
</template>

<style scoped>
.header-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  margin-inline-start: auto;
}
.header-action { position: relative; }
.header-action-button {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border: 0;
  border-radius: var(--sui-radius-md);
  background: transparent;
  color: var(--sui-fg-muted);
  cursor: pointer;
}
.header-action-button:hover,
.header-action-button[aria-expanded='true'] {
  background: var(--sui-bg-hover);
  color: var(--sui-fg);
}
.header-action-menu {
  position: absolute;
  inset-block-start: calc(100% + 6px);
  inset-inline-end: 0;
  z-index: var(--sui-z-dropdown);
  min-width: 120px;
  padding: 4px;
  border: 1px solid var(--sui-border);
  border-radius: var(--sui-radius-lg);
  background: var(--sui-bg);
  box-shadow: var(--sui-shadow-md);
}
.header-action-option {
  display: block;
  width: 100%;
  padding: 6px 12px;
  border: 0;
  border-radius: var(--sui-radius-md);
  background: transparent;
  color: var(--sui-fg-secondary);
  font: inherit;
  font-size: var(--sui-fs-md);
  text-align: start;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}
.header-action-option:hover,
.header-action-option[aria-pressed='true'] {
  background: var(--sui-bg-hover);
  color: var(--sui-fg);
}
.header-action-button:focus-visible,
.header-action-option:focus-visible {
  outline: 2px solid var(--sui-primary);
  outline-offset: -2px;
}
@media (max-width: 480px) {
  .header-actions { gap: 2px; }
  .header-action-button { width: 30px; }
}
</style>
