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

function formatTime(iso: string | null): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

export default function App() {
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

  const [rightTab, setRightTab] = useState<'simulator' | 'webhooks' | 'info'>('simulator')
  const [simTarget, setSimTarget] = useState<'current' | 'new'>('current')
  const [simName, setSimName] = useState('Andres Silva')
  const [simWaId, setSimWaId] = useState('15550100188')
  const [simText, setSimText] = useState('')
  const [expandedWh, setExpandedWh] = useState<number | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const selectedIdRef = useRef<number | null>(null)
  selectedIdRef.current = selectedId
  const messagesEndRef = useRef<HTMLDivElement | null>(null)

  const notify = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200)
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
      notify('Demo data reset')
      loadAll().catch(() => {})
    })

    return () => {
      socket.disconnect()
    }
  }, [loadAll, notify])

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? null,
    [conversations, selectedId],
  )

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase()
    return conversations.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false
      if (!q) return true
      const hay = [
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
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]))
    } catch (err) {
      notify((err as Error).message)
    } finally {
      setSending(false)
    }
  }

  const handlePatch = async (
    patch: Partial<{
      status: Conversation['status']
      priority: Conversation['priority']
      assigned_agent_id: number | null
    }>,
  ) => {
    if (!selectedConversation) return
    try {
      await api.updateConversation(selectedConversation.id, patch)
    } catch (err) {
      notify((err as Error).message)
    }
  }

  const sendSimulatedCustomer = async (text: string, customMessageId?: string) => {
    const useCurrent = simTarget === 'current' && selectedConversation?.contact
    const waId = useCurrent ? selectedConversation!.contact!.wa_id : simWaId.trim() || '15550100188'
    const name = useCurrent ? selectedConversation!.contact!.name : simName.trim() || 'Demo Visitor'

    try {
      const res = await api.simulateInbound({
        wa_id: waId,
        contact_name: name,
        text,
        message_id: customMessageId,
      })
      if (res.deduplicated_ids.length > 0) {
        notify(`Idempotency check: duplicate wamid ${res.deduplicated_ids[0]} ignored!`)
      } else {
        notify('Signed WhatsApp webhook delivered via Socket.IO')
      }
      setSimText('')
    } catch (err) {
      notify((err as Error).message)
    }
  }

  const handleIdempotencyTest = async () => {
    const fixedWamid = `wamid.idem.${Date.now()}`
    await sendSimulatedCustomer('Testing duplicate Meta webhook delivery (idempotency check).', fixedWamid)
    await sendSimulatedCustomer('Testing duplicate Meta webhook delivery (idempotency check).', fixedWamid)
    setRightTab('webhooks')
  }

  const customerVisibleMessages = useMemo(
    () => messages.filter((m) => m.direction !== 'internal_note'),
    [messages],
  )

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-badge">ER</span>
          <div>
            <h1>
              edmarod.com<span className="brand-slash">/</span>Support Desk
            </h1>
            <small>
              Realtime Socket.IO + PostgreSQL ·{' '}
              {demoMode ? 'Simulated HMAC Webhook Mode' : 'Live Meta Mode'}
            </small>
          </div>
        </div>
        <nav className="eco-nav" aria-label="Ecosystem navigation">
          <a href="https://edmarod.com">Portfolio</a>
          <a href="https://docs.edmarod.com">Docs</a>
          <a href="https://excel.edmarod.com">Excel</a>
          <a href="https://data.edmarod.com">Data</a>
          <a href="/" className="is-active">
            Support
          </a>
        </nav>
        <div className="topbar-meta">
          <span className={`pill ${connected ? 'pill-green' : 'pill-rose'}`}>
            <i className={`live-dot${connected ? '' : ' offline'}`} />
            {connected ? 'Socket Connected' : 'Reconnecting'}
          </span>
          {metrics && (
            <>
              <span className="pill pill-sky">Open: {metrics.open_conversations}</span>
              <span className="pill pill-rose">Urgent: {metrics.urgent_open}</span>
              <span className="pill pill-amber">1st Resp: {metrics.avg_first_response_sec}s</span>
            </>
          )}
          <a href="https://status.edmarod.com" target="_blank" rel="noopener noreferrer">
            Status ↗
          </a>
        </div>
      </header>

      <div className="workspace">
        {/* Column 1: Queue */}
        <aside className="col col-queue">
          <div className="queue-header">
            <input
              className="search-input"
              placeholder="Search customer, company, tag..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="filter-tabs">
              {(['all', 'open', 'pending', 'resolved'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`filter-tab${statusFilter === st ? ' active' : ''}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {st[0].toUpperCase() + st.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="queue-list">
            {filteredConversations.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`conv-card prio-${c.priority}${c.id === selectedId ? ' selected' : ''}`}
                onClick={() => handleSelectConversation(c.id)}
              >
                <div className="conv-top">
                  <span className="conv-name">{c.contact?.name ?? 'Unknown'}</span>
                  <span className="conv-time">{formatTime(c.last_message_at)}</span>
                </div>
                <div className="conv-company">
                  {c.contact?.company} · {c.priority.toUpperCase()}
                </div>
                <div className="conv-preview">{c.last_message_preview || c.subject}</div>
                <div className="conv-foot">
                  <div className="tag-list">
                    {c.tags.slice(0, 3).map((t) => (
                      <span key={t} className="tag">
                        #{t}
                      </span>
                    ))}
                  </div>
                  {c.unread_count > 0 && <span className="unread-badge">{c.unread_count}</span>}
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Column 2: Active Thread */}
        <section className="col">
          {selectedConversation ? (
            <>
              <div className="thread-header">
                <div className="thread-title">
                  <h2>
                    {selectedConversation.contact?.name} ·{' '}
                    <span className="muted-inline">
                      {selectedConversation.contact?.company}
                    </span>
                  </h2>
                  <small>
                    WhatsApp +{selectedConversation.contact?.wa_id} · {selectedConversation.subject}
                  </small>
                </div>
                <div className="thread-controls">
                  <select
                    aria-label="Status"
                    value={selectedConversation.status}
                    onChange={(e) =>
                      handlePatch({ status: e.target.value as Conversation['status'] })
                    }
                  >
                    <option value="open">Open</option>
                    <option value="pending">Pending</option>
                    <option value="resolved">Resolved</option>
                  </select>
                  <select
                    aria-label="Priority"
                    value={selectedConversation.priority}
                    onChange={(e) =>
                      handlePatch({ priority: e.target.value as Conversation['priority'] })
                    }
                  >
                    <option value="urgent">Urgent</option>
                    <option value="high">High</option>
                    <option value="normal">Normal</option>
                    <option value="low">Low</option>
                  </select>
                  <select
                    aria-label="Assignee"
                    value={selectedConversation.assigned_agent_id ?? ''}
                    onChange={(e) =>
                      handlePatch({
                        assigned_agent_id: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                  >
                    <option value="">Unassigned</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="messages-scroll">
                {messages.map((m) => (
                  <div key={m.id} className={`msg-row ${m.direction}`}>
                    <div className="msg-bubble">{m.body}</div>
                    <span className="msg-meta">
                      {m.direction === 'internal_note' ? '🔒 Internal Note · ' : ''}
                      {m.sender_name} · {formatTime(m.created_at)}
                      {m.direction === 'outbound' ? ` · ${m.status === 'read' ? '✓✓ read' : '✓✓'}` : ''}
                    </span>
                  </div>
                ))}
                <div ref={messagesEndRef} />
              </div>

              <form className="composer" onSubmit={handleSendAgent}>
                <div className="quick-bar">
                  {quickReplies.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      className="chip-btn"
                      onClick={() => setComposerText(q.body)}
                      title={q.body}
                    >
                      {q.shortcut} · {q.title}
                    </button>
                  ))}
                </div>
                <div className="composer-modes">
                  <button
                    type="button"
                    className={`chip-btn${composerMode === 'outbound' ? ' active' : ''}`}
                    onClick={() => setComposerMode('outbound')}
                  >
                    💬 WhatsApp Reply
                  </button>
                  <button
                    type="button"
                    className={`chip-btn${composerMode === 'internal_note' ? ' active' : ''}`}
                    onClick={() => setComposerMode('internal_note')}
                  >
                    🔒 Internal Note
                  </button>
                </div>
                <div className="composer-input-row">
                  <textarea
                    rows={2}
                    placeholder={
                      composerMode === 'outbound'
                        ? 'Reply via WhatsApp (Enter to send)...'
                        : 'Add private internal note for team...'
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
                  <button
                    type="submit"
                    disabled={sending || !composerText.trim()}
                    className={`btn-send${composerMode === 'internal_note' ? ' note' : ''}`}
                  >
                    {composerMode === 'outbound' ? 'Send' : 'Save Note'}
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="empty-state">Select a conversation to begin.</div>
          )}
        </section>

        {/* Column 3: Simulator, Webhook Inspector & Metrics */}
        <aside className="col col-right">
          <div className="right-tabs">
            <button
              type="button"
              className={`right-tab${rightTab === 'simulator' ? ' active' : ''}`}
              onClick={() => setRightTab('simulator')}
            >
              WhatsApp Sim
            </button>
            <button
              type="button"
              className={`right-tab${rightTab === 'webhooks' ? ' active' : ''}`}
              onClick={() => setRightTab('webhooks')}
            >
              Webhooks ({webhookEvents.length})
            </button>
            <button
              type="button"
              className={`right-tab${rightTab === 'info' ? ' active' : ''}`}
              onClick={() => setRightTab('info')}
            >
              Metrics &amp; CRM
            </button>
          </div>

          <div className="right-body">
            {rightTab === 'simulator' && (
              <>
                <div className="sim-box">
                  <h3>Customer Phone Simulator (Real HMAC Webhook)</h3>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                    <button
                      type="button"
                      className={`chip-btn${simTarget === 'current' ? ' active' : ''}`}
                      onClick={() => setSimTarget('current')}
                    >
                      Active Contact
                    </button>
                    <button
                      type="button"
                      className={`chip-btn${simTarget === 'new' ? ' active' : ''}`}
                      onClick={() => setSimTarget('new')}
                    >
                      New Customer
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
                        placeholder="WA ID (e.g. 15550100188)"
                      />
                    </div>
                  )}
                  <div className="scenario-stack">
                    <button
                      type="button"
                      className="chip-btn"
                      onClick={() =>
                        sendSimulatedCustomer(
                          'URGENTE: nuestro sistema de pagos está caído con error 502 en producción!',
                        )
                      }
                    >
                      🚨 Trigger Urgent Outage (Auto-Triage)
                    </button>
                    <button
                      type="button"
                      className="chip-btn"
                      onClick={() =>
                        sendSimulatedCustomer(
                          'Hola, solicito reembolso por un cobro duplicado en mi factura mensual.',
                        )
                      }
                    >
                      💳 Trigger Billing / Refund Inquiry
                    </button>
                    <button type="button" className="chip-btn" onClick={handleIdempotencyTest}>
                      🔁 Test Webhook Idempotency (2x same wamid)
                    </button>
                  </div>
                </div>

                <div className="wa-phone">
                  <div className="wa-phone-head">
                    <div>
                      <strong>DemoCorp Support (WhatsApp)</strong>
                      <small>
                        Acting as:{' '}
                        {simTarget === 'current' && selectedConversation?.contact
                          ? selectedConversation.contact.name
                          : simName}
                      </small>
                    </div>
                    <span className="pill pill-green">HMAC Signed</span>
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
                      <div style={{ color: '#8696a0', fontSize: '0.76rem', padding: 8 }}>
                        Send a message below to open a brand new WhatsApp conversation thread in
                        PostgreSQL &amp; Socket.IO.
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
                  <div key={ev.id} className="wh-card">
                    <div className="wh-head">
                      <strong>{ev.event_type}</strong>
                      <span className={`pill ${ev.deduplicated ? 'pill-amber' : 'pill-green'}`}>
                        {ev.deduplicated
                          ? 'DEDUPLICATED'
                          : ev.signature_valid
                            ? 'HMAC VALID'
                            : 'UNSIGNED'}
                      </span>
                    </div>
                    <div className="wh-meta">
                      {ev.external_id} · {ev.processed_ms} ms · {formatTime(ev.created_at)}
                    </div>
                    <button
                      type="button"
                      className="chip-btn"
                      style={{ marginTop: 6 }}
                      onClick={() => setExpandedWh(expandedWh === ev.id ? null : ev.id)}
                    >
                      {expandedWh === ev.id ? 'Hide JSON' : 'Inspect Meta Payload'}
                    </button>
                    {expandedWh === ev.id && (
                      <pre className="wh-json">{JSON.stringify(ev.payload, null, 2)}</pre>
                    )}
                  </div>
                ))}
              </>
            )}

            {rightTab === 'info' && (
              <>
                {selectedConversation?.contact && (
                  <div className="sim-box">
                    <h3>Contact CRM Profile</h3>
                    <div>
                      <strong>{selectedConversation.contact.name}</strong> (
                      {selectedConversation.contact.tier.toUpperCase()})
                    </div>
                    <div className="crm-meta">
                      Company: {selectedConversation.contact.company}
                      <br />
                      WhatsApp ID: +{selectedConversation.contact.wa_id}
                      <br />
                      First Response:{' '}
                      {selectedConversation.first_response_sec
                        ? `${selectedConversation.first_response_sec}s`
                        : 'Pending'}
                    </div>
                  </div>
                )}

                {metrics && (
                  <div className="metric-grid">
                    <div className="metric-tile">
                      <span>Open Queue</span>
                      <strong>{metrics.open_conversations}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>Resolved</span>
                      <strong>{metrics.resolved_conversations}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>Total Messages</span>
                      <strong>{metrics.total_messages}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>Webhooks Audited</span>
                      <strong>{metrics.total_webhooks}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>Deduplicated</span>
                      <strong>{metrics.deduplicated_webhooks}</strong>
                    </div>
                    <div className="metric-tile">
                      <span>Avg 1st Response</span>
                      <strong>{metrics.avg_first_response_sec}s</strong>
                    </div>
                  </div>
                )}

                {demoMode && (
                  <button
                    type="button"
                    className="btn-danger"
                    onClick={() => api.resetDemo().catch((err) => notify(err.message))}
                  >
                    Reset Fictitious Demo Database
                  </button>
                )}
              </>
            )}
          </div>
        </aside>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
