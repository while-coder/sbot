import { api } from './api'

export interface DefaultAgentSettings {
  channelDefaults: { agent: string }
  agents: Record<string, { model?: string }>
}

export async function setDefaultAgentModel(model: string): Promise<void> {
  const { channelDefaults, agents } = await api.get<DefaultAgentSettings>('/api/settings')
  const id = channelDefaults.agent
  const agent = agents[id]
  if (!agent) throw new Error('未找到默认智能体')
  if (agent.model !== model) await api.put(`/api/agents/${id}`, { ...agent, model })
}
