import { computed, ref, watchEffect } from 'vue'
import { desktopSettingsTheme } from '@/shared/desktopSettings'

type ThemeMode = 'light' | 'dark' | 'system'

const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(systemTheme.matches)
const savedTheme = localStorage.getItem('sbot-theme')
const themeMode = ref<ThemeMode>(desktopSettingsTheme ?? (
  savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : 'system'
))
const isDark = computed(() => themeMode.value === 'system' ? systemDark.value : themeMode.value === 'dark')

systemTheme.addEventListener('change', event => { systemDark.value = event.matches })
watchEffect(() => {
  document.documentElement.setAttribute('data-theme', isDark.value ? 'dark' : 'light')
})

function setThemeMode(mode: ThemeMode) {
  themeMode.value = mode
  localStorage.setItem('sbot-theme', mode)
}

export function useTheme() {
  return { isDark, themeMode, setThemeMode }
}

export { isDark }
