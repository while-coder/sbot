const theme = new URLSearchParams(window.location.search).get('desktopSettings')

export const desktopSettingsTheme =
  window.parent !== window && (theme === 'light' || theme === 'dark') ? theme : undefined
