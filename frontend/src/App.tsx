import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { io, type Socket } from 'socket.io-client'
import { api } from './api'
import type {
  Agent,
  Conversation,
  Message,
  Metrics,
  QuickReply,
  WebhookEvent,
} from './types'

interface SelectOption {
  value: string
  label: string
  dotColor?: string
}

function CustomSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: SelectOption[]
  onChange: (val: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const current = options.find((o) => o.value === value) ?? options[0]

  return (
    <div className={`c-select${open ? ' is-open' : ''}`} ref={ref}>
      <button
        type="button"
        className="c-select-btn"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
      >
        <span className="c-select-k">{label}</span>
        <span className="c-select-v">
          {current?.dotColor && (
            <i className="c-dot" style={{ background: current.dotColor }} />
          )}
          <span className="c-select-txt">{current?.label ?? '—'}</span>
          <svg
            className="c-chev"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </button>
      {open && (
        <div className="c-select-menu" role="listbox">
          {options.map((opt) => {
            const active = opt.value === value
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                className={`c-select-opt${active ? ' is-selected' : ''}`}
                onClick={() => {
                  setOpen(false)
                  onChange(opt.value)
                }}
              >
                <span className="c-opt-left">
                  {opt.dotColor && (
                    <i className="c-dot" style={{ background: opt.dotColor }} />
                  )}
                  <span>{opt.label}</span>
                </span>
                {active && <span className="c-check">✓</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function formatTime(iso: string | null): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function getInitials(name?: string | null): string {
  if (!name) return '??'
  const parts = name.trim().split(/\s+/)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase()
}

function ticketCode(id: number): string {
  return `TKT-${String(1000 + id)}`
}

function priorityLabel(p: Conversation['priority']): string {
  switch (p) {
    case 'urgent':
      return 'P1 · URGENT'
    case 'high':
      return 'P2 · HIGH'
    case 'normal':
      return 'P3 · NORMAL'
    default:
      return 'P4 · LOW'
  }
}

function computeSlaInfo(conv: Conversation): {
  label: string
  pct: number
  tone: 'ok' | 'warn' | 'err'
  detail: string
} {
  if (conv.status === 'resolved') {
    return {
      label: 'SLA Met · Resolved',
      pct: 100,
      tone: 'ok',
      detail: conv.first_response_sec
        ? `1st response in ${conv.first_response_sec}s`
        : 'Closed cleanly',
    }
  }
  const targetMin =
    conv.priority === 'urgent' ? 15 : conv.priority === 'high' ? 30 : 120
  if (conv.first_response_sec != null) {
    const pct = Math.min(100, Math.round((conv.first_response_sec / (targetMin * 60)) * 100))
    const tone = pct > 85 ? 'err' : pct > 55 ? 'warn' : 'ok'
    return {
      label: `1st Response: ${conv.first_response_sec}s`,
      pct: Math.max(12, pct),
      tone,
      detail: `Target < ${targetMin}m · Active triage`,
    }
  }
  if (conv.sla_due_at) {
    const diffMs = new Date(conv.sla_due_at).getTime() - Date.now()
    const minsLeft = Math.round(diffMs / 60000)
    if (minsLeft <= 0) {
      return {
        label: 'SLA Breached',
        pct: 100,
        tone: 'err',
        detail: `Overdue by ${Math.abs(minsLeft)}m · Escalate immediately`,
      }
    }
    const pct = Math.max(15, Math.min(95, Math.round(100 - (minsLeft / targetMin) * 100)))
    return {
      label: `${minsLeft}m remaining`,
      pct,
      tone: minsLeft <= 10 ? 'err' : minsLeft <= 25 ? 'warn' : 'ok',
      detail: `Response target < ${targetMin}m`,
    }
  }
  return {
    label: `Target < ${targetMin}m`,
    pct: 35,
    tone: conv.priority === 'urgent' ? 'err' : 'ok',
    detail: 'Awaiting first agent reply',
  }
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('edmarod-support-theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })
  const [activeView, setActiveView] = useState<'desk' | 'board' | 'playbook'>('desk')
  const [boardAgentFilter, setBoardAgentFilter] = useState<number | 'all'>('all')

  const [connected, setConnected] = useState(false)
  const [demoMode, setDemoMode] = useState(true)
  const [agents, setAgents] = useState<Agent[]>([])
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [webhookEvents, setWebhookEvents] = useState<WebhookEvent[]>([])
  const [metrics, setMetrics] = useState<Metrics | null>(null)

  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'pending' | 'resolved'>('all')
  const [search, setSearch] = useState('')
  const [composerText, setComposerText] = useState('')
  const [composerMode, setComposerMode] = useState<'outbound' | 'internal_note'>('outbound')
  const [sending, setSending] = useState(false)

  const [rightTab, setRightTab] = useState<'crm' | 'simulator' | 'webhooks'>('crm')
  const [simTarget, setSimTarget] = useState<'current' | 'new'>('current')
  const [simName, setSimName] = useState('Andres Silva')
  const [simWaId, setSimWaId] = useState('15550100188')
  const [simText, setSimText] = useState('')
  const [expandedWh, setExpandedWh] = useState<number | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const selectedIdRef = useRef<number | null>(null)
  selectedIdRef.current = selectedId
  const messagesEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try {
      localStorage.setItem('edmarod-support-theme', theme)
    } catch {
      // ignore storage failure
    }
  }, [theme])

  const notify = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400)
  }, [])

  const loadThread = useCallback(async (id: number) => {
    const conv = await api.getConversation(id, true)
    setMessages(conv.messages ?? [])
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, ...conv, unread_count: 0 } : c)),
    )
  }, [])

  const loadAll = useCallback(async () => {
    const data = await api.bootstrap()
    setDemoMode(data.demo_mode)
    setAgents(data.agents)
    setQuickReplies(data.quick_replies)
    setConversations(data.conversations)
    setWebhookEvents(data.webhook_events)
    setMetrics(data.metrics)
    if (data.conversations.length > 0) {
      const nextId =
        selectedIdRef.current && data.conversations.some((c) => c.id === selectedIdRef.current)
          ? selectedIdRef.current
          : data.conversations[0].id
      setSelectedId(nextId)
      await loadThread(nextId)
    } else {
      setSelectedId(null)
      setMessages([])
    }
  }, [loadThread])

  useEffect(() => {
    loadAll().catch((err) => notify(`Bootstrap error: ${err.message}`))
  }, [loadAll, notify])

  useEffect(() => {
    const socket: Socket = io({
      transports: ['websocket', 'polling'],
      reconnection: true,
    })

    socket.on('connect', () => setConnected(true))
    socket.on('disconnect', () => setConnected(false))

    socket.on('message:new', (msg: Message) => {
      if (msg.conversation_id === selectedIdRef.current) {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
      }
      api.getMetrics().then(setMetrics).catch(() => {})
    })

    socket.on('conversation:updated', (updated: Conversation) => {
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === updated.id)
        const next = exists
          ? prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c))
          : [updated, ...prev]
        return next.sort((a, b) =>
          (b.last_message_at ?? '').localeCompare(a.last_message_at ?? ''),
        )
      })
      api.getMetrics().then(setMetrics).catch(() => {})
    })

    socket.on('webhook:received', (ev: WebhookEvent) => {
      setWebhookEvents((prev) => [ev, ...prev.filter((e) => e.id !== ev.id)].slice(0, 30))
      api.getMetrics().then(setMetrics).catch(() => {})
    })

    socket.on('demo:reset', () => {
      notify('Demo database restored to clean initial state')
      loadAll().catch(() => {})
    })

    return () => {
      socket.disconnect()
    }
  }, [loadAll, notify])

  useEffect(() => {
    if (activeView === 'desk') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, activeView])

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? null,
    [conversations, selectedId],
  )

  const counts = useMemo(() => {
    return {
      all: conversations.length,
      open: conversations.filter((c) => c.status === 'open').length,
      pending: conversations.filter((c) => c.status === 'pending').length,
      resolved: conversations.filter((c) => c.status === 'resolved').length,
    }
  }, [conversations])

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase()
    return conversations.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false
      if (!q) return true
      const hay = [
        ticketCode(c.id),
        c.contact?.name,
        c.contact?.company,
        c.contact?.wa_id,
        c.subject,
        c.last_message_preview,
        ...c.tags,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [conversations, statusFilter, search])

  const handleSelectConversation = async (id: number) => {
    setSelectedId(id)
    setActiveView('desk')
    try {
      await loadThread(id)
    } catch (err) {
      notify((err as Error).message)
    }
  }

  const handleSendAgent = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!selectedConversation || !composerText.trim() || sending) return
    setSending(true)
    try {
      const res = await api.sendMessage(selectedConversation.id, {
        body: composerText.trim(),
        direction: composerMode,
      })
      setComposerText('')
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message],
      )
    } catch (err) {
      notify((err as Error).message)
    } finally {
      setSending(false)
    }
  }

  const handlePatch = async (
    id: number,
    patch: Partial<{
      status: Conversation['status']
      priority: Conversation['priority']
      assigned_agent_id: number | null
    }>,
  ) => {
    try {
      await api.updateConversation(id, patch)
      notify(`Updated ${ticketCode(id)} cleanly`)
    } catch (err) {
      notify((err as Error).message)
    }
  }

  const sendSimulatedCustomer = async (
    text: string,
    customMessageId?: string,
    forceNew?: boolean,
  ) => {
    const useCurrent = !forceNew && simTarget === 'current' && selectedConversation?.contact
    const waId = useCurrent
      ? selectedConversation!.contact!.wa_id
      : simWaId.trim() || '15550100188'
    const name = useCurrent
      ? selectedConversation!.contact!.name
      : simName.trim() || 'Enterprise Visitor'

    try {
      const res = await api.simulateInbound({
        wa_id: waId,
        contact_name: name,
        text,
        message_id: customMessageId,
      })
      if (res.deduplicated_ids.length > 0) {
        notify(`Idempotency verified: duplicate ${res.deduplicated_ids[0]} ignored!`)
      } else {
        notify('HMAC-signed WhatsApp webhook processed & broadcast via Socket.IO')
      }
      setSimText('')
    } catch (err) {
      notify((err as Error).message)
    }
  }

  const handleIdempotencyTest = async () => {
    const fixedWamid = `wamid.idem.${Date.now()}`
    await sendSimulatedCustomer(
      'Testing duplicate Meta webhook retry delivery (idempotency guard).',
      fixedWamid,
    )
    await sendSimulatedCustomer(
      'Testing duplicate Meta webhook retry delivery (idempotency guard).',
      fixedWamid,
    )
    setActiveView('desk')
    setRightTab('webhooks')
  }

  const openNewTicketDrawer = () => {
    setActiveView('desk')
    setRightTab('simulator')
    setSimTarget('new')
    notify('Create a new ticket in the WhatsApp HMAC Simulator on the right')
  }

  const customerVisibleMessages = useMemo(
    () => messages.filter((m) => m.direction !== 'internal_note'),
    [messages],
  )

  const statusOptions: SelectOption[] = [
    { value: 'open', label: 'Open', dotColor: '#4f46e5' },
    { value: 'pending', label: 'Pending', dotColor: '#d97706' },
    { value: 'resolved', label: 'Resolved', dotColor: '#16a34a' },
  ]

  const priorityOptions: SelectOption[] = [
    { value: 'urgent', label: 'P1 · Urgent', dotColor: '#e11d48' },
    { value: 'high', label: 'P2 · High', dotColor: '#ea580c' },
    { value: 'normal', label: 'P3 · Normal', dotColor: '#0284c7' },
    { value: 'low', label: 'P4 · Low', dotColor: '#64748b' },
  ]

  const assigneeOptions: SelectOption[] = useMemo(
    () => [
      { value: '', label: 'Unassigned', dotColor: '#94a3b8' },
      ...agents.map((a) => ({
        value: String(a.id),
        label: a.name,
        dotColor: a.online ? '#16a34a' : '#94a3b8',
      })),
    ],
    [agents],
  )

  const slaInfo = selectedConversation ? computeSlaInfo(selectedConversation) : null

  const boardConversations = useMemo(() => {
    if (boardAgentFilter === 'all') return conversations
    return conversations.filter((c) => c.assigned_agent_id === boardAgentFilter)
  }, [conversations, boardAgentFilter])

  return (
    <div className="app-shell">
      {/* Dedicated Standalone Helpdesk Topbar (zero portfolio nav clutter) */}
      <header className="topbar">
        <div className="brand-group">
          <a className="brand" href="/">
            <span className="brand-mark" aria-hidden="true">
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </span>
            <span>Support Desk</span>
          </a>
          <span className={`live-pill ${connected ? 'is-ok' : 'is-err'}`}>
            <i className={`live-dot${connected ? '' : ' offline'}`} />
            {connected ? 'Socket Connected' : 'Reconnecting'}
          </span>
        </div>

        <nav className="app-tabs" role="tablist" aria-label="Support operations views">
          <button
            type="button"
            className={`nav-tab${activeView === 'desk' ? ' is-active' : ''}`}
            onClick={() => setActiveView('desk')}
          >
            Ticket Desk
          </button>
          <button
            type="button"
            className={`nav-tab${activeView === 'board' ? ' is-active' : ''}`}
            onClick={() => setActiveView('board')}
          >
            Team &amp; Ops Board
          </button>
          <button
            type="button"
            className={`nav-tab${activeView === 'playbook' ? ' is-active' : ''}`}
            onClick={() => setActiveView('playbook')}
          >
            Deploy &amp; Team Playbook
          </button>
        </nav>

        <div className="topbar-actions">
          {metrics && (
            <span className="meta-chip" title="Average first response time across tickets">
              SLA 1st Resp: <strong>{metrics.avg_first_response_sec}s</strong>
            </span>
          )}
          <button
            type="button"
            className="btn btn-mono"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? '☀ Light' : '☾ Dark'}
          </button>
          <button type="button" className="btn btn-primary" onClick={openNewTicketDrawer}>
            + New Ticket
          </button>
        </div>
      </header>

      {/* VIEW 1: ENTERPRISE 3-PANE TICKET DESK */}
      {activeView === 'desk' && (
        <div className="desk-workspace">
          {/* Column 1: Ticket Queue */}
          <aside className="pane pane-queue">
            <div className="queue-head">
              <div className="queue-title-row">
                <span className="kicker">TICKET QUEUE</span>
                <span className="queue-live-badge">{counts.open} open</span>
              </div>
              <div className="seg-tabs" role="tablist">
                {(['all', 'open', 'pending', 'resolved'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`seg-btn${statusFilter === st ? ' is-active' : ''}`}
                    onClick={() => setStatusFilter(st)}
                  >
                    {st === 'all'
                      ? `All ${counts.all}`
                      : st === 'open'
                        ? `Open ${counts.open}`
                        : st === 'pending'
                          ? `Pend ${counts.pending}`
                          : `Done ${counts.resolved}`}
                  </button>
                ))}
              </div>
              <div className="search-wrap">
                <svg
                  className="search-ico"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                >
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  className="search-input"
                  placeholder="Filter by TKT ID, company, tag..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            <div className="queue-list">
              {filteredConversations.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`ticket-card prio-${c.priority}${c.id === selectedId ? ' is-selected' : ''}`}
                  onClick={() => handleSelectConversation(c.id)}
                >
                  <div className="ticket-card-top">
                    <span className="tkt-id">{ticketCode(c.id)}</span>
                    <span className={`prio-chip prio-${c.priority}`}>
                      {c.priority.toUpperCase()}
                    </span>
                  </div>
                  <div className="ticket-subject">{c.subject}</div>
                  <div className="ticket-sub">
                    <span>
                      {c.contact?.name ?? 'Unknown'} · {c.contact?.company ?? 'External'}
                    </span>
                    <span className="mono">{formatTime(c.last_message_at)}</span>
                  </div>
                  <div className="ticket-preview">{c.last_message_preview}</div>
                  <div className="ticket-foot">
                    <div className="tag-list">
                      <span className={`status-dot-tag st-${c.status}`}>{c.status}</span>
                      {c.tags.slice(0, 2).map((t) => (
                        <span key={t} className="tag">
                          #{t}
                        </span>
                      ))}
                    </div>
                    <div className="ticket-foot-right">
                      {c.assigned_agent && (
                        <span
                          className="mini-avatar"
                          title={`Assigned to ${c.assigned_agent.name}`}
                          style={{ background: c.assigned_agent.avatar_color || '#4f46e5' }}
                        >
                          {getInitials(c.assigned_agent.name)}
                        </span>
                      )}
                      {c.unread_count > 0 && (
                        <span className="unread-badge">{c.unread_count}</span>
                      )}
                    </div>
                  </div>
                </button>
              ))}
              {filteredConversations.length === 0 && (
                <div className="empty-inline">No tickets match this filter.</div>
              )}
            </div>
          </aside>

          {/* Column 2: Active Enterprise Thread */}
          <section className="pane pane-thread">
            {selectedConversation ? (
              <>
                <div className="thread-header">
                  <div className="thread-title-block">
                    <div className="thread-badges">
                      <span className="tkt-id is-lg">{ticketCode(selectedConversation.id)}</span>
                      <span className={`prio-chip prio-${selectedConversation.priority}`}>
                        {priorityLabel(selectedConversation.priority)}
                      </span>
                      <span className="channel-tag">via WhatsApp Cloud Webhook</span>
                    </div>
                    <h2>{selectedConversation.subject}</h2>
                    <div className="thread-requester-line">
                      <span>{selectedConversation.contact?.name}</span>
                      <span>·</span>
                      <span>{selectedConversation.contact?.company}</span>
                      <span>·</span>
                      <span className="mono">+{selectedConversation.contact?.wa_id}</span>
                    </div>
                  </div>

                  <div className="thread-controls">
                    <CustomSelect
                      label="Status"
                      value={selectedConversation.status}
                      options={statusOptions}
                      onChange={(v) =>
                        handlePatch(selectedConversation.id, {
                          status: v as Conversation['status'],
                        })
                      }
                    />
                    <CustomSelect
                      label="Priority"
                      value={selectedConversation.priority}
                      options={priorityOptions}
                      onChange={(v) =>
                        handlePatch(selectedConversation.id, {
                          priority: v as Conversation['priority'],
                        })
                      }
                    />
                    <CustomSelect
                      label="Assignee"
                      value={
                        selectedConversation.assigned_agent_id != null
                          ? String(selectedConversation.assigned_agent_id)
                          : ''
                      }
                      options={assigneeOptions}
                      onChange={(v) =>
                        handlePatch(selectedConversation.id, {
                          assigned_agent_id: v ? Number(v) : null,
                        })
                      }
                    />
                  </div>
                </div>

                {/* Live Enterprise SLA Strip */}
                {slaInfo && (
                  <div className={`sla-strip tone-${slaInfo.tone}`}>
                    <div className="sla-strip-left">
                      <span className="sla-k">SLA TARGET</span>
                      <strong>{slaInfo.label}</strong>
                      <span className="sla-detail">{slaInfo.detail}</span>
                    </div>
                    <div className="sla-strip-right">
                      <div className="sla-bar-track">
                        <div className="sla-bar-fill" style={{ width: `${slaInfo.pct}%` }} />
                      </div>
                      {selectedConversation.status !== 'resolved' ? (
                        <button
                          type="button"
                          className="btn-xs btn-xs-ok"
                          onClick={() =>
                            handlePatch(selectedConversation.id, { status: 'resolved' })
                          }
                        >
                          ✓ Mark Resolved
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => handlePatch(selectedConversation.id, { status: 'open' })}
                        >
                          ↺ Reopen
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="messages-scroll">
                  {messages.map((m) => {
                    const isAgent = m.direction === 'outbound'
                    const isNote = m.direction === 'internal_note'
                    return (
                      <div key={m.id} className={`msg-item dir-${m.direction}`}>
                        <div className="msg-head">
                          <span
                            className={`msg-avatar ${isAgent ? 'is-agent' : isNote ? 'is-note' : 'is-customer'}`}
                          >
                            {getInitials(m.sender_name)}
                          </span>
                          <span className="msg-sender">{m.sender_name}</span>
                          {isAgent && <span className="role-chip">STAFF ENG</span>}
                          {isNote && (
                            <span className="note-chip">🔒 INTERNAL TEAM NOTE (PRIVATE)</span>
                          )}
                          <span className="msg-time mono">
                            {formatTime(m.created_at)}
                            {isAgent ? (m.status === 'read' ? ' · ✓✓ read' : ' · ✓✓') : ''}
                          </span>
                        </div>
                        <div className={`msg-bubble dir-${m.direction}`}>{m.body}</div>
                      </div>
                    )
                  })}
                  <div ref={messagesEndRef} />
                </div>

                <form className="composer" onSubmit={handleSendAgent}>
                  <div className="macros-row">
                    <span className="macros-label">Macros:</span>
                    {quickReplies.map((q) => (
                      <button
                        key={q.id}
                        type="button"
                        className="macro-chip"
                        onClick={() => setComposerText(q.body)}
                        title={q.body}
                      >
                        {q.shortcut} · {q.title}
                      </button>
                    ))}
                  </div>
                  <div className="composer-mode-bar">
                    <div className="seg-tabs">
                      <button
                        type="button"
                        className={`seg-btn${composerMode === 'outbound' ? ' is-active' : ''}`}
                        onClick={() => setComposerMode('outbound')}
                      >
                        💬 Public WhatsApp Reply
                      </button>
                      <button
                        type="button"
                        className={`seg-btn${composerMode === 'internal_note' ? ' is-active-amber' : ''}`}
                        onClick={() => setComposerMode('internal_note')}
                      >
                        🔒 Private Team Note
                      </button>
                    </div>
                    <span className="composer-hint mono">
                      {composerMode === 'outbound'
                        ? 'Visible to customer via WhatsApp'
                        : 'Only visible to internal support team'}
                    </span>
                  </div>
                  <div className={`composer-box${composerMode === 'internal_note' ? ' is-note' : ''}`}>
                    <textarea
                      rows={2}
                      placeholder={
                        composerMode === 'outbound'
                          ? 'Write a technical response to customer (Enter to send)...'
                          : 'Share root cause, logs, or handoff notes with your team...'
                      }
                      value={composerText}
                      onChange={(e) => setComposerText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault()
                          handleSendAgent()
                        }
                      }}
                    />
                    <div className="composer-foot">
                      <span className="mono" style={{ fontSize: '11px', color: 'var(--muted)' }}>
                        Socket.IO live broadcast · PostgreSQL persisted
                      </span>
                      <button
                        type="submit"
                        disabled={sending || !composerText.trim()}
                        className={`btn ${composerMode === 'internal_note' ? 'btn-amber' : 'btn-primary'}`}
                      >
                        {composerMode === 'outbound' ? 'Send Reply →' : 'Save Team Note'}
                      </button>
                    </div>
                  </div>
                </form>
              </>
            ) : (
              <div className="empty-state">Select a ticket from the queue to inspect.</div>
            )}
          </section>

          {/* Column 3: Right Inspector (CRM & SLA | WhatsApp Sim | Webhooks) */}
          <aside className="pane pane-right">
            <div className="right-tabs">
              <button
                type="button"
                className={`right-tab${rightTab === 'crm' ? ' is-active' : ''}`}
                onClick={() => setRightTab('crm')}
              >
                CRM &amp; SLA
              </button>
              <button
                type="button"
                className={`right-tab${rightTab === 'simulator' ? ' is-active' : ''}`}
                onClick={() => setRightTab('simulator')}
              >
                WhatsApp Sim
              </button>
              <button
                type="button"
                className={`right-tab${rightTab === 'webhooks' ? ' is-active' : ''}`}
                onClick={() => setRightTab('webhooks')}
              >
                Webhooks ({webhookEvents.length})
              </button>
            </div>

            <div className="right-body">
              {rightTab === 'crm' && (
                <>
                  {selectedConversation?.contact && (
                    <div className="insp-card">
                      <span className="kicker">REQUESTER</span>
                      <div className="req-row">
                        <span className="req-avatar">
                          {getInitials(selectedConversation.contact.name)}
                        </span>
                        <div>
                          <strong>{selectedConversation.contact.name}</strong>
                          <div className="req-sub">
                            {selectedConversation.contact.company} ·{' '}
                            {selectedConversation.contact.tier.toUpperCase()}
                          </div>
                        </div>
                      </div>
                      <div className="req-meta mono">
                        WhatsApp: +{selectedConversation.contact.wa_id}
                      </div>
                    </div>
                  )}

                  {selectedConversation && slaInfo && (
                    <div className={`insp-card sla-card tone-${slaInfo.tone}`}>
                      <div className="sla-card-top">
                        <span className="kicker">SLA &amp; ESCALATION</span>
                        <strong className="mono">{slaInfo.label}</strong>
                      </div>
                      <div className="sla-card-sub">{slaInfo.detail}</div>
                      <div className="sla-bar-track" style={{ width: '100%', marginTop: 8 }}>
                        <div className="sla-bar-fill" style={{ width: `${slaInfo.pct}%` }} />
                      </div>
                      <div className="quick-actions-row">
                        <button
                          type="button"
                          className="macro-chip"
                          onClick={() =>
                            handlePatch(selectedConversation.id, { priority: 'urgent' })
                          }
                        >
                          ⚡ Escalate P1
                        </button>
                        <button
                          type="button"
                          className="macro-chip"
                          onClick={() => setRightTab('simulator')}
                        >
                          📱 Test Inbound
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="insp-card">
                    <span className="kicker">ONLINE TEAM ROSTER ({agents.length})</span>
                    <div className="roster-mini">
                      {agents.map((a) => {
                        const load = conversations.filter(
                          (c) => c.assigned_agent_id === a.id && c.status !== 'resolved',
                        ).length
                        return (
                          <div key={a.id} className="roster-row">
                            <span
                              className="mini-avatar"
                              style={{ background: a.avatar_color || '#4f46e5' }}
                            >
                              {getInitials(a.name)}
                            </span>
                            <div className="roster-info">
                              <strong>{a.name}</strong>
                              <span>{a.role}</span>
                            </div>
                            <span className="roster-load mono">{load} active</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {metrics && (
                    <div className="insp-card">
                      <span className="kicker">REALTIME METRICS (POSTGRESQL)</span>
                      <div className="metric-grid">
                        <div className="metric-tile">
                          <span>Open</span>
                          <strong>{metrics.open_conversations}</strong>
                        </div>
                        <div className="metric-tile">
                          <span>Urgent</span>
                          <strong style={{ color: 'var(--rose)' }}>{metrics.urgent_open}</strong>
                        </div>
                        <div className="metric-tile">
                          <span>Resolved</span>
                          <strong style={{ color: 'var(--emerald)' }}>
                            {metrics.resolved_conversations}
                          </strong>
                        </div>
                        <div className="metric-tile">
                          <span>Messages</span>
                          <strong>{metrics.total_messages}</strong>
                        </div>
                        <div className="metric-tile">
                          <span>Webhooks</span>
                          <strong>{metrics.total_webhooks}</strong>
                        </div>
                        <div className="metric-tile">
                          <span>Deduped</span>
                          <strong>{metrics.deduplicated_webhooks}</strong>
                        </div>
                      </div>
                    </div>
                  )}

                  {demoMode && (
                    <button
                      type="button"
                      className="btn btn-danger-outline"
                      onClick={() => api.resetDemo().catch((err) => notify(err.message))}
                    >
                      ↺ Reset Demo Database
                    </button>
                  )}
                </>
              )}

              {rightTab === 'simulator' && (
                <>
                  <div className="insp-card">
                    <span className="kicker">HMAC-SHA256 WEBHOOK SIMULATOR</span>
                    <div className="seg-tabs" style={{ marginTop: 8, marginBottom: 10 }}>
                      <button
                        type="button"
                        className={`seg-btn${simTarget === 'current' ? ' is-active' : ''}`}
                        onClick={() => setSimTarget('current')}
                      >
                        Active Contact
                      </button>
                      <button
                        type="button"
                        className={`seg-btn${simTarget === 'new' ? ' is-active' : ''}`}
                        onClick={() => setSimTarget('new')}
                      >
                        New Customer Ticket
                      </button>
                    </div>
                    {simTarget === 'new' && (
                      <div className="sim-inputs">
                        <input
                          value={simName}
                          onChange={(e) => setSimName(e.target.value)}
                          placeholder="Customer Name"
                        />
                        <input
                          value={simWaId}
                          onChange={(e) => setSimWaId(e.target.value)}
                          placeholder="WhatsApp ID (e.g. 15550100188)"
                        />
                      </div>
                    )}
                    <div className="scenario-stack">
                      <button
                        type="button"
                        className="macro-chip"
                        onClick={() =>
                          sendSimulatedCustomer(
                            'URGENTE: nuestro gateway de pagos devolvió error 502 en producción!',
                          )
                        }
                      >
                        🚨 Trigger P1 Outage (Auto-Triage)
                      </button>
                      <button
                        type="button"
                        className="macro-chip"
                        onClick={() =>
                          sendSimulatedCustomer(
                            'Hola, solicito reembolso por un cobro duplicado en nuestra factura.',
                          )
                        }
                      >
                        💳 Trigger Billing / Refund Ticket
                      </button>
                      <button
                        type="button"
                        className="macro-chip"
                        onClick={handleIdempotencyTest}
                      >
                        🔁 Test Webhook Idempotency (2x wamid)
                      </button>
                    </div>
                  </div>

                  <div className="wa-phone">
                    <div className="wa-phone-head">
                      <div>
                        <strong>WhatsApp Customer View</strong>
                        <small>
                          Acting as:{' '}
                          {simTarget === 'current' && selectedConversation?.contact
                            ? selectedConversation.contact.name
                            : simName}
                        </small>
                      </div>
                      <span className="hmac-pill">HMAC Valid</span>
                    </div>
                    <div className="wa-phone-msgs">
                      {simTarget === 'current' ? (
                        customerVisibleMessages.map((m) => (
                          <div
                            key={m.id}
                            className={`wa-bubble ${m.direction === 'inbound' ? 'customer' : 'agent'}`}
                          >
                            {m.body}
                          </div>
                        ))
                      ) : (
                        <div className="wa-empty">
                          Send a message below to open a brand-new ticket in PostgreSQL and stream
                          it over Socket.IO.
                        </div>
                      )}
                    </div>
                    <form
                      className="wa-phone-form"
                      onSubmit={(e) => {
                        e.preventDefault()
                        if (simText.trim()) sendSimulatedCustomer(simText.trim())
                      }}
                    >
                      <input
                        value={simText}
                        onChange={(e) => setSimText(e.target.value)}
                        placeholder="Type as WhatsApp customer..."
                      />
                      <button type="submit">Send</button>
                    </form>
                  </div>
                </>
              )}

              {rightTab === 'webhooks' && (
                <>
                  {webhookEvents.map((ev) => (
                    <div key={ev.id} className="insp-card">
                      <div className="wh-head">
                        <strong>{ev.event_type}</strong>
                        <span className={`wh-pill ${ev.deduplicated ? 'is-warn' : 'is-ok'}`}>
                          {ev.deduplicated
                            ? 'DEDUPLICATED'
                            : ev.signature_valid
                              ? 'HMAC VALID'
                              : 'UNSIGNED'}
                        </span>
                      </div>
                      <div className="wh-meta mono">
                        {ev.external_id} · {ev.processed_ms}ms · {formatTime(ev.created_at)}
                      </div>
                      <button
                        type="button"
                        className="macro-chip"
                        style={{ marginTop: 8 }}
                        onClick={() => setExpandedWh(expandedWh === ev.id ? null : ev.id)}
                      >
                        {expandedWh === ev.id ? 'Hide JSON Payload' : 'Inspect JSON Payload'}
                      </button>
                      {expandedWh === ev.id && (
                        <pre className="wh-json">{JSON.stringify(ev.payload, null, 2)}</pre>
                      )}
                    </div>
                  ))}
                  {webhookEvents.length === 0 && (
                    <div className="empty-inline">
                      No webhooks captured yet. Use WhatsApp Sim to trigger a signed delivery.
                    </div>
                  )}
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* VIEW 2: TEAM & OPS BOARD */}
      {activeView === 'board' && (
        <main className="page-scroll">
          <div className="page-container">
            <div className="section-head">
              <div>
                <h1>Team Workload &amp; Enterprise Ticket Board</h1>
                <p>
                  Live multi-agent triage board synced via PostgreSQL &amp; Socket.IO. Filter by
                  engineer or move tickets across lifecycle stages.
                </p>
              </div>
              <div className="board-filters">
                <button
                  type="button"
                  className={`macro-chip${boardAgentFilter === 'all' ? ' is-active' : ''}`}
                  onClick={() => setBoardAgentFilter('all')}
                >
                  All Engineers ({conversations.length})
                </button>
                {agents.map((a) => {
                  const openLoad = conversations.filter(
                    (c) => c.assigned_agent_id === a.id && c.status !== 'resolved',
                  ).length
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={`macro-chip${boardAgentFilter === a.id ? ' is-active' : ''}`}
                      onClick={() => setBoardAgentFilter(a.id)}
                    >
                      <span
                        className="c-dot"
                        style={{ background: a.online ? '#16a34a' : '#94a3b8' }}
                      />
                      {a.name} ({openLoad})
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="roster-cards">
              {agents.map((a) => {
                const assigned = conversations.filter((c) => c.assigned_agent_id === a.id)
                const activeCount = assigned.filter((c) => c.status !== 'resolved').length
                const urgentCount = assigned.filter(
                  (c) => c.priority === 'urgent' && c.status !== 'resolved',
                ).length
                return (
                  <div key={a.id} className="agent-card">
                    <div className="agent-card-top">
                      <span
                        className="req-avatar"
                        style={{ background: a.avatar_color || '#4f46e5', color: '#fff' }}
                      >
                        {getInitials(a.name)}
                      </span>
                      <div>
                        <strong>{a.name}</strong>
                        <div className="req-sub">{a.role}</div>
                      </div>
                      <span className={`live-pill ${a.online ? 'is-ok' : ''}`}>
                        {a.online ? 'Online' : 'Away'}
                      </span>
                    </div>
                    <div className="agent-stats mono">
                      <span>Active: {activeCount}</span>
                      <span>P1 Urgent: {urgentCount}</span>
                      <span>Total: {assigned.length}</span>
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="kanban-grid">
              {(
                [
                  { key: 'open', title: 'Open · Triage Queue', tone: 'indigo' },
                  { key: 'pending', title: 'Pending · In Progress / Waiting', tone: 'amber' },
                  { key: 'resolved', title: 'Resolved · SLA Closed', tone: 'emerald' },
                ] as const
              ).map((col) => {
                const items = boardConversations.filter((c) => c.status === col.key)
                return (
                  <div key={col.key} className="kanban-col">
                    <div className={`kanban-head tone-${col.tone}`}>
                      <strong>{col.title}</strong>
                      <span className="mono">{items.length}</span>
                    </div>
                    <div className="kanban-list">
                      {items.map((c) => (
                        <div key={c.id} className={`kanban-card prio-${c.priority}`}>
                          <div className="ticket-card-top">
                            <span className="tkt-id">{ticketCode(c.id)}</span>
                            <span className={`prio-chip prio-${c.priority}`}>
                              {priorityLabel(c.priority)}
                            </span>
                          </div>
                          <h3>{c.subject}</h3>
                          <div className="ticket-sub">
                            <span>
                              {c.contact?.name} · {c.contact?.company}
                            </span>
                          </div>
                          <div className="kanban-actions">
                            <button
                              type="button"
                              className="btn-xs btn-xs-primary"
                              onClick={() => handleSelectConversation(c.id)}
                            >
                              Open Thread →
                            </button>
                            {c.status === 'open' && (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() => handlePatch(c.id, { status: 'pending' })}
                              >
                                Move Pending
                              </button>
                            )}
                            {c.status !== 'resolved' ? (
                              <button
                                type="button"
                                className="btn-xs btn-xs-ok"
                                onClick={() => handlePatch(c.id, { status: 'resolved' })}
                              >
                                ✓ Resolve
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() => handlePatch(c.id, { status: 'open' })}
                              >
                                ↺ Reopen
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                      {items.length === 0 && (
                        <div className="empty-inline">No tickets in this stage.</div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </main>
      )}

      {/* VIEW 3: ENTERPRISE DEPLOYMENT & TEAM WORKFLOW PLAYBOOK */}
      {activeView === 'playbook' && (
        <main className="page-scroll">
          <div className="page-container">
            <div className="section-head">
              <div>
                <h1>Deployment Architecture &amp; Enterprise Team Playbook</h1>
                <p>
                  How this support platform is deployed in production with zero exposed VPS ports,
                  and how a multi-tier engineering team operates tickets end-to-end.
                </p>
              </div>
              <div className="board-filters">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setActiveView('desk')
                    setRightTab('simulator')
                    sendSimulatedCustomer(
                      'URGENTE: error 502 en checkout de producción tras el despliegue!',
                      undefined,
                      true,
                    )
                  }}
                >
                  🚨 Run Live Auto-Triage Demo
                </button>
                <button type="button" className="btn" onClick={handleIdempotencyTest}>
                  🔁 Run 2x Idempotency Test
                </button>
              </div>
            </div>

            <div className="playbook-section">
              <h2 className="pb-h2">1. Production Deployment Pipeline (Zero-Port VPS + Cloudflare)</h2>
              <div className="arch-grid">
                <div className="arch-step">
                  <span className="arch-num">01 · EDGE INGRESS</span>
                  <h3>Cloudflare Edge + Tunnel</h3>
                  <p>
                    Terminates TLS 1.3 and routes <code>support.edmarod.com</code> through an
                    outbound-only <code>cloudflared</code> tunnel. Zero public ports open on the
                    Ubuntu VPS.
                  </p>
                </div>
                <div className="arch-step">
                  <span className="arch-num">02 · BUILD &amp; SHIP</span>
                  <h3>GitHub Actions → GHCR → Coolify</h3>
                  <p>
                    Multi-stage Dockerfile compiles React/TypeScript via Vite and packages Python
                    3.12 + Flask + Gevent. CI runs pytest &amp; pushes immutable SHA images to GHCR
                    for zero-downtime Coolify swaps.
                  </p>
                </div>
                <div className="arch-step">
                  <span className="arch-num">03 · WEBHOOK SECURITY</span>
                  <h3>HMAC-SHA256 + Idempotency</h3>
                  <p>
                    Every Meta WhatsApp Cloud API payload is verified with HMAC-SHA256 and
                    deduplicated by unique <code>wamid</code> in PostgreSQL so provider retries
                    never duplicate tickets.
                  </p>
                </div>
                <div className="arch-step">
                  <span className="arch-num">04 · REALTIME SYNC</span>
                  <h3>Socket.IO + PostgreSQL</h3>
                  <p>
                    Gevent WebSocket workers fan out <code>message:new</code>,{' '}
                    <code>conversation:updated</code>, and <code>webhook:received</code> across
                    every connected team browser in milliseconds.
                  </p>
                </div>
              </div>
            </div>

            <div className="playbook-section">
              <h2 className="pb-h2">2. How an Enterprise Support Team Operates This Platform</h2>
              <div className="sop-grid">
                <div className="sop-card">
                  <span className="sop-badge tone-rose">STAGE 1 · AUTO-TRIAGE</span>
                  <h3>Keyword Escalation &amp; SLA Assignment</h3>
                  <p>
                    Inbound customer messages containing incident terms (<code>502</code>,{' '}
                    <code>urgente</code>, <code>caído</code>) automatically escalate to{' '}
                    <strong>P1 Urgent</strong> with a 15-minute SLA countdown and crimson queue
                    highlighting.
                  </p>
                </div>
                <div className="sop-card">
                  <span className="sop-badge tone-indigo">STAGE 2 · TEAM ROUTING</span>
                  <h3>L1 / L2 / Staff Engineering Assignment</h3>
                  <p>
                    Leads balance load using the <strong>Team &amp; Ops Board</strong>, assigning
                    tickets by domain and online presence without colliding on the same thread.
                  </p>
                </div>
                <div className="sop-card">
                  <span className="sop-badge tone-amber">STAGE 3 · PRIVATE COLLABORATION</span>
                  <h3>Amber Internal Team Notes</h3>
                  <p>
                    Engineers switch the composer to <strong>🔒 Private Team Note</strong> to share
                    stack traces, database locks, or refund approvals. Internal notes are visually
                    isolated in amber and never sent to WhatsApp.
                  </p>
                </div>
                <div className="sop-card">
                  <span className="sop-badge tone-emerald">STAGE 4 · RESOLUTION &amp; AUDIT</span>
                  <h3>Macros, First-Response SLA &amp; Webhook Trail</h3>
                  <p>
                    Agents send standardized replies via one-click macros, track real{' '}
                    <code>first_response_sec</code> metrics, mark tickets resolved, and retain a
                    full JSON webhook audit log for compliance.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </main>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
