import type { BootstrapPayload, Conversation, Message, Metrics } from './types'

export interface ActorContext {
  id: number
  role: string
}

function actorHeaders(actor?: ActorContext | null): Record<string, string> {
  if (!actor) return {}
  return {
    'X-Actor-Id': String(actor.id),
    'X-Actor-Role': actor.role,
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const data = await res.json()
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`)
  }
  return data as T
}

export const api = {
  bootstrap: () => req<BootstrapPayload>('/api/v1/bootstrap'),
  getMetrics: () => req<Metrics>('/api/v1/metrics'),
  getConversation: (id: number, markRead = true) =>
    req<Conversation>(`/api/v1/conversations/${id}?mark_read=${markRead ? 'true' : 'false'}`),
  updateConversation: (
    id: number,
    patch: Partial<{
      status: Conversation['status']
      priority: Conversation['priority']
      assigned_agent_id: number | null
      tags: string[]
    }>,
    actor?: ActorContext | null,
  ) =>
    req<Conversation>(`/api/v1/conversations/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeaders(actor) },
      body: JSON.stringify(patch),
    }),
  sendMessage: (
    id: number,
    payload: { body: string; direction: 'outbound' | 'internal_note'; sender_name?: string },
    actor?: ActorContext | null,
  ) =>
    req<{ message: Message; conversation: Conversation }>(`/api/v1/conversations/${id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeaders(actor) },
      body: JSON.stringify(payload),
    }),
  simulateInbound: (payload: {
    wa_id: string
    contact_name: string
    text: string
    message_id?: string
  }) =>
    req<{ status: string; processed_count: number; deduplicated_ids: string[] }>(
      '/api/v1/simulator/inbound',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  resetDemo: (actor?: ActorContext | null) =>
    req<{ status: string }>('/api/v1/demo/reset', {
      method: 'POST',
      headers: actorHeaders(actor),
    }),
}
