import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '@/shared/api'
import { toast, confirm } from '@qingfeng346/ui-kit'

export type AgendaStatus = 'pending' | 'done' | 'cancelled' | 'expired'
export type AgendaPriority = 'low' | 'normal' | 'high'
export type AgendaSource = 'user' | 'tool' | 'sync' | 'rule'
export type AgendaTriggerKind = 'absolute' | 'interval' | 'cron'
export type AgendaTriggerAction = 'notify' | 'notify_and_record' | 'invoke'
export type AgendaStatusFilter = AgendaStatus | 'all'

export interface AgendaItem {
  id: number
  content: string
  schedule: AgendaSchedule
  status: AgendaStatus
  priority: AgendaPriority
  dueAt: number | null
  source: AgendaSource
  createdAt: number
  updatedAt: number
  doneAt: number | null
}

export interface AgendaSchedule {
  kind: AgendaTriggerKind
  expr: string
  action: AgendaTriggerAction
  message: string
  channelSessionId: number
  enabled: boolean
  fireCount: number
  maxFires: number
  lastFiredAt: number | null
  nextFireAt: number | null
}

/** trigger fire 审计日志行（只读）。每次触发（含手动）落一行，服务端按 firedAt DESC 返回。 */
export interface AgendaTriggerFire {
  id: number
  itemId: number
  /** 计划触发时刻（毫秒）。手动触发时与 firedAt 相同。 */
  scheduledAt: number
  /** 实际触发时刻（毫秒）。 */
  firedAt: number
  /** 是否投递成功。 */
  delivered: boolean
  action: AgendaTriggerAction
  /** 本次触发的描述文本。 */
  message: string
}

export interface AgendaRow extends AgendaItem {
  agendaId: string
}

export function firstNextFire(row: AgendaRow): number | null {
  return row.schedule.enabled ? row.schedule.nextFireAt : null
}

export function isOverdue(row: AgendaRow, now = Date.now()): boolean {
  return row.status === 'pending' && row.schedule.enabled && row.dueAt != null && row.dueAt < now
}

export function useAgendas(agendaId: () => string) {
  const { t } = useI18n()
  const agendas = ref<AgendaRow[]>([])
  const loading = ref(false)
  const statusFilter = ref<AgendaStatusFilter>('pending')
  const pendingCount = computed(() => agendas.value.filter(row => row.status === 'pending').length)
  const dueCount = computed(() => agendas.value.filter(row => isOverdue(row)).length)
  const cancelledCount = computed(() => agendas.value.filter(row => row.status === 'cancelled').length)
  const activeCount = computed(() => agendas.value.filter(row => row.schedule.enabled).length)
  let request = 0

  async function load(): Promise<void> {
    const id = agendaId()
    const current = ++request
    if (!id) {
      agendas.value = []
      loading.value = false
      return
    }
    loading.value = true
    try {
      const query = new URLSearchParams({ agendaId: id, status: statusFilter.value, limit: '300' })
      const res = await apiFetch(`/api/agendas?${query}`)
      if (current === request) agendas.value = res.data ?? []
    } catch (error) {
      if (current === request) toast.show('error', (error as Error).message)
    } finally {
      if (current === request) loading.value = false
    }
  }

  async function save(id: number | undefined, fields: Record<string, unknown>): Promise<void> {
    await apiFetch(id === undefined ? '/api/agendas' : `/api/agendas/${id}`,
      id === undefined ? 'POST' : 'PATCH', { ...fields, agendaId: agendaId() })
    await load()
  }

  async function act(row: AgendaRow, action: 'complete' | 'cancel' | 'pause' | 'resume' | 'remove' | 'fire') {
    const titleKey = {
      complete: 'confirm_complete', cancel: 'confirm_cancel', pause: 'confirm_pause',
      resume: 'confirm_resume', remove: 'confirm_delete', fire: 'confirm_fire_trigger',
    }[action]
    if (!await confirm.show({
      title: t(`agenda.${titleKey}`, { id: row.id }),
      content: '',
    })) return
    try {
      const path = `/api/agendas/${row.id}`
      if (action === 'remove') {
        await apiFetch(`${path}?agendaId=${encodeURIComponent(row.agendaId)}`, 'DELETE')
      } else {
        const res = await apiFetch(`${path}/${action}`, 'POST', { agendaId: row.agendaId })
        if (action === 'fire') {
          if (res.data?.ok) toast.show('success', t('agenda.fire_trigger_ok'))
          else toast.show('error', t('agenda.fire_trigger_no_delivery'))
        }
      }
      await load()
    } catch (error) {
      toast.show('error', (error as Error).message)
    }
  }

  return { agendas, loading, statusFilter, pendingCount, dueCount, cancelledCount, activeCount, load, save, act }
}
