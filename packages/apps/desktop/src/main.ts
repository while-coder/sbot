import { createApp } from 'vue'
import App from './App.vue'
import './styles/app.css'
import { initTheme } from './theme/theme'
import { initBackendStore } from './lib/backend'
import { initMenuBridge } from './lib/menuBridge'
import { setupLogger } from './lib/logger'

setupLogger()

window.addEventListener('error', (e) => {
  console.error('[desktop] uncaught error:', e.error ?? e.message)
})
window.addEventListener('unhandledrejection', (e) => {
  console.error('[desktop] unhandled rejection:', e.reason)
})

initTheme()
initMenuBridge()

const app = createApp(App)
app.config.errorHandler = (error, _instance, info) => {
  console.error('[desktop] Vue error:', info, error)
}
app.mount('#app')
void initBackendStore()
