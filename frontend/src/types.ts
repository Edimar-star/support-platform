export interface Agent {
  id: number
  name: string
  email: string
  role: string
  avatar_color: string
  online: boolean
}

export interface Contact {
  id: number
  wa_id: string
  name: string
  company: string
  tier: string
  language: string
  created_at: string | null
}

export interface Message {
  id: number
  conversation_id: number
  external_message_id: string | null
  direction: 'inbound' | 'outbound' | 'internal_note'
  sender_name: string
  body: string
  status: string
  created_at: string | null
}

export interface Conversation {
  id: number
  status: 'open' | 'pending' | 'resolved'
  priority: 'urgent' | 'high' | 'normal' | 'low'
  subject: string
  channel: string
  tags: string[]
  unread_count: number
  sla_due_at: string | null
  first_response_sec: number | null
  last_message_preview: string
  last_message_at: string | null
  created_at: string | null
  contact: Contact | null
  assigned_agent: Agent | null
  assigned_agent_id: number | null
  messages?: Message[]
}

export interface WebhookEvent {
  id: number
  external_id: string
  provider: string
  event_type: string
  signature_valid: boolean
  deduplicated: boolean
  processed_ms: number
  payload: Record<string, unknown>
  created_at: string | null
}

export interface QuickReply {
  id: number
  shortcut: string
  title: string
  body: string
}

export interface Metrics {
  total_conversations: number
  open_conversations: number
  pending_conversations: number
  resolved_conversations: number
  urgent_open: number
  avg_first_response_sec: number
  total_messages: number
  total_webhooks: number
  deduplicated_webhooks: number
}

export interface BootstrapPayload {
  demo_mode: boolean
  agents: Agent[]
  quick_replies: QuickReply[]
  conversations: Conversation[]
  webhook_events: WebhookEvent[]
  metrics: Metrics
}
