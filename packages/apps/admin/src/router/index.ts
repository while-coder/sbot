import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/chat' },
  { path: '/chat', name: 'chat', component: () => import('@/views/chat/ChatView.vue') },
  {
    path: '/settings',
    meta: { section: 'settings' },
    component: () => import('@/layouts/Layout.vue'),
    children: [
      { path: '', name: 'settings', component: () => import('@/views/SettingsView.vue') },
      { path: 'channels', name: 'channels', alias: '/channels', component: () => import('@/views/chat/ChannelsView.vue') },
      { path: 'session-profiles', name: 'session-profiles', alias: '/session-profiles', component: () => import('@/views/chat/SessionProfilesView.vue') },
      { path: 'models', name: 'models', alias: '/models', component: () => import('@/views/models/ModelsView.vue') },
      { path: 'agents', name: 'agents', alias: '/agents', component: () => import('@/views/agents/AgentsView.vue') },
      { path: 'savers', name: 'savers', alias: '/savers', component: () => import('@/views/savers/SaversView.vue') },
      { path: 'memory-profiles', name: 'memory-profiles', alias: '/memory-profiles', component: () => import('@/views/automation/MemoryProfilesView.vue') },
      { path: 'agenda-profiles', name: 'agenda-profiles', alias: '/agenda-profiles', component: () => import('@/views/automation/AgendaProfilesView.vue') },
      { path: 'mcp', name: 'mcp', alias: '/mcp', component: () => import('@/views/runtime/McpView.vue') },
      { path: 'skills', name: 'skills', alias: '/skills', component: () => import('@/views/runtime/SkillsView.vue') },
      { path: 'prompts', name: 'prompts', alias: '/prompts', component: () => import('@/views/runtime/PromptsView.vue') },
      { path: 'explorer', name: 'explorer', alias: '/explorer', component: () => import('@/views/admin/ExplorerView.vue') },
      { path: 'logs', name: 'logs', alias: '/logs', component: () => import('@/views/admin/LogsView.vue') },
      { path: 'token-usage', name: 'token-usage', alias: '/token-usage', component: () => import('@/views/admin/TokenUsageView.vue') },
      { path: 'about', name: 'about', alias: '/about', component: () => import('@/views/admin/AboutView.vue') },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/chat' },
]

export default createRouter({
  history: createWebHashHistory(),
  routes,
})
