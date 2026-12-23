<script setup lang="ts">
import { SMessageHost } from '@qingfeng346/ui-kit'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import AdminHeaderActions from '@/components/AdminHeaderActions.vue'
import { desktopSettingsTheme } from '@/shared/desktopSettings'

const { t } = useI18n()
const route = useRoute()
const logoUrl = import.meta.env.BASE_URL + 'logo.svg'
</script>

<template>
  <div class="admin-shell">
    <header v-if="!desktopSettingsTheme" class="admin-header">
      <div class="admin-title">
        <img :src="logoUrl" width="26" height="26" alt="" />
        <h1>SBot</h1>
      </div>
      <nav class="admin-nav" :aria-label="t('nav.main_menu')">
        <RouterLink class="admin-nav-link" :to="{ name: 'chat' }" exact-active-class="active">
          {{ t('nav.chat') }}
        </RouterLink>
        <div class="admin-settings-nav" :class="{ active: route.meta.section === 'settings' }">
          <RouterLink
            class="admin-nav-link"
            :aria-current="route.meta.section === 'settings' ? 'true' : undefined"
            :to="{ name: 'settings' }"
          >
            {{ t('nav.open_settings') }}
          </RouterLink>
          <div id="admin-sidebar-toggle-slot"></div>
        </div>
      </nav>
      <AdminHeaderActions />
    </header>
    <div class="admin-content">
      <RouterView />
    </div>
  </div>
  <SMessageHost :confirm-text="t('common.confirm')" :cancel-text="t('common.cancel')" />
</template>

<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body, #app { height: 100%; }
body {
  font-family: var(--sui-font);
  font-size: var(--sui-fs-lg);
  color: var(--sui-fg);
  background: var(--sui-bg-page);
}
</style>

<style scoped>
.admin-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
}
.admin-header {
  display: flex;
  align-items: center;
  gap: 22px;
  min-height: 52px;
  padding: 6px 16px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--sui-border);
  background: var(--sui-bg);
}
.admin-title,
.admin-nav {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}
.admin-title h1 {
  font-size: var(--sui-fs-lg);
  font-weight: 700;
}
.admin-nav-link {
  display: inline-flex;
  align-items: center;
  min-height: 34px;
  padding: 7px 12px;
  border-radius: var(--sui-radius-md);
  color: var(--sui-fg-secondary);
  font-size: var(--sui-fs-md);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}
.admin-nav-link:hover {
  background: var(--sui-bg-hover);
  color: var(--sui-fg);
}
.admin-nav-link.active,
.admin-settings-nav.active {
  background: var(--sui-bg-active);
  color: var(--sui-fg);
}
.admin-settings-nav {
  display: flex;
  border-radius: var(--sui-radius-md);
}
.admin-settings-nav.active .admin-nav-link { color: inherit; }
#admin-sidebar-toggle-slot { display: flex; }
.admin-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
@media (max-width: 480px) {
  .admin-header { gap: 6px; padding-inline: 8px; }
  .admin-title { gap: 6px; }
  .admin-nav { gap: 2px; }
  .admin-nav-link { padding-inline: 6px; }
}
@media (max-width: 360px) {
  .admin-title h1 {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}
</style>
