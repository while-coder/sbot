import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import automation from '@sbot/chat-ui/automation/locales/zh'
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
app.use(createI18n({
  legacy: false,
  locale: 'zh',
  messages: {
    zh: {
      ...automation,
      common: { cancel: '取消', save: '保存', refresh: '刷新', loading: '加载中…' },
    },
  },
}))
app.config.errorHandler = (error, _instance, info) => {
  console.error('[desktop] Vue error:', info, error)
}
app.mount('#app')
void initBackendStore()
