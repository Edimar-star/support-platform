"""REST API endpoints for Inbox, WhatsApp Webhooks, Client Simulator, and Metrics."""

from __future__ import annotations

import json
import time
from collections import defaultdict, deque
from typing import Any

from flask import Blueprint, Response, current_app, jsonify, request
from sqlalchemy import func, or_, text

from support_platform import __version__
from support_platform.extensions import db, socketio
from support_platform.models import (
    Agent,
    Contact,
    Conversation,
    Message,
    QuickReply,
    WebhookEvent,
    utcnow,
)
from support_platform.seed import seed_demo_data
from support_platform.services.whatsapp import (
    build_simulated_whatsapp_payload,
    compute_hmac_signature,
    process_whatsapp_webhook,
)

api_bp = Blueprint("api", __name__)

# Lightweight in-memory sliding-window rate limiter for public demo write endpoints
_RATE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
_RATE_WINDOW_SEC = 60.0
_RATE_LIMIT_MAX = 40


def _check_rate_limit() -> tuple[dict[str, str], int] | None:
    if current_app.config.get("TESTING"):
        return None
    ip = (request.headers.get("CF-Connecting-IP") or request.remote_addr or "unknown").strip()
    now = time.monotonic()
    bucket = _RATE_BUCKETS[ip]
    while bucket and now - bucket[0] > _RATE_WINDOW_SEC:
        bucket.popleft()
    if len(bucket) >= _RATE_LIMIT_MAX:
        return {"error": "Rate limit exceeded (40 requests/min). Please wait a moment."}, 429
    bucket.append(now)
    return None


def _resolve_actor() -> tuple[str, int | None, str | None]:
    """Resolve authenticated actor role/id from headers (verified against DB when X-Actor-Id is sent)."""
    actor_id_raw = (request.headers.get("X-Actor-Id") or "").strip()
    actor_role_hdr = (request.headers.get("X-Actor-Role") or "").strip().lower()

    if actor_id_raw:
        try:
            agent = db.session.get(Agent, int(actor_id_raw))
            if agent:
                return (agent.role or "viewer").lower(), agent.id, agent.name
        except ValueError:
            pass

    if actor_role_hdr in {"admin", "agent", "viewer"}:
        return actor_role_hdr, None, None

    return "admin", None, None


def _authorize_ticket_action(
    conv: Conversation,
    action: str,
    patch_data: dict[str, Any] | None = None,
) -> tuple[dict[str, str], int] | None:
    """Enforce enterprise RBAC on ticket mutations and replies."""
    role, actor_id, _ = _resolve_actor()

    if role == "admin":
        return None

    if role == "viewer":
        return (
            {
                "error": "403 Forbidden: Role 'viewer' is read-only and cannot edit tickets or post messages.",
                "code": "RBAC_READ_ONLY",
            },
            403,
        )

    # role == "agent"
    if action == "internal_note":
        return None

    owned_by_other = (
        conv.assigned_agent_id is not None
        and actor_id is not None
        and conv.assigned_agent_id != actor_id
    )
    if owned_by_other:
        owner_name = conv.assigned_agent.name if conv.assigned_agent else "another engineer"
        return (
            {
                "error": f"403 Forbidden: Ticket is assigned to {owner_name}. Agents can only edit own/unassigned tickets (or post internal notes).",
                "code": "RBAC_NOT_ASSIGNEE",
            },
            403,
        )

    if action == "patch" and patch_data and "assigned_agent_id" in patch_data:
        target_id = patch_data["assigned_agent_id"]
        if target_id not in (None, "") and actor_id is not None and int(target_id) != actor_id:
            return (
                {
                    "error": "403 Forbidden: Only 'admin' can reassign tickets to another engineer. Agents may only claim or unassign.",
                    "code": "RBAC_REASSIGN_ADMIN_ONLY",
                },
                403,
            )

    return None


def compute_metrics() -> dict[str, Any]:
    total_convs = db.session.query(func.count(Conversation.id)).scalar() or 0
    open_convs = db.session.query(func.count(Conversation.id)).filter(Conversation.status == "open").scalar() or 0
    pending_convs = db.session.query(func.count(Conversation.id)).filter(Conversation.status == "pending").scalar() or 0
    resolved_convs = db.session.query(func.count(Conversation.id)).filter(Conversation.status == "resolved").scalar() or 0
    urgent_open = (
        db.session.query(func.count(Conversation.id))
        .filter(Conversation.status != "resolved", Conversation.priority == "urgent")
        .scalar()
        or 0
    )
    avg_frt = db.session.query(func.avg(Conversation.first_response_sec)).filter(
        Conversation.first_response_sec.is_not(None)
    ).scalar()
    total_msgs = db.session.query(func.count(Message.id)).scalar() or 0
    total_webhooks = db.session.query(func.count(WebhookEvent.id)).scalar() or 0
    dedup_webhooks = (
        db.session.query(func.count(WebhookEvent.id)).filter(WebhookEvent.deduplicated.is_(True)).scalar() or 0
    )
    return {
        "total_conversations": int(total_convs),
        "open_conversations": int(open_convs),
        "pending_conversations": int(pending_convs),
        "resolved_conversations": int(resolved_convs),
        "urgent_open": int(urgent_open),
        "avg_first_response_sec": int(round(float(avg_frt))) if avg_frt is not None else 0,
        "total_messages": int(total_msgs),
        "total_webhooks": int(total_webhooks),
        "deduplicated_webhooks": int(dedup_webhooks),
    }


@api_bp.get("/health")
def health():
    db.session.execute(text("SELECT 1"))
    metrics = compute_metrics()
    return jsonify(
        {
            "status": "ok",
            "service": "edmarod-support-platform",
            "version": __version__,
            "mode": "simulation" if current_app.config.get("DEMO_SIMULATION_MODE") else "live",
            "database": db.engine.dialect.name,
            "socketio_async_mode": socketio.async_mode,
            "conversations": metrics["total_conversations"],
            "messages": metrics["total_messages"],
        }
    )


@api_bp.get("/api/v1/bootstrap")
def bootstrap():
    # Ensure existing seeded demo DB reflects all 3 RBAC roles (admin, agent, viewer)
    sofia = db.session.query(Agent).filter(Agent.email == "sofia@demo.edmarod.com").first()
    if sofia and sofia.role != "viewer":
        sofia.role = "viewer"
        sofia.online = True
        db.session.commit()

    convs = db.session.query(Conversation).order_by(Conversation.last_message_at.desc()).all()
    agents = db.session.query(Agent).order_by(Agent.id.asc()).all()
    quick_replies = db.session.query(QuickReply).order_by(QuickReply.id.asc()).all()
    events = db.session.query(WebhookEvent).order_by(WebhookEvent.id.desc()).limit(25).all()
    return jsonify(
        {
            "demo_mode": bool(current_app.config.get("DEMO_SIMULATION_MODE")),
            "agents": [a.to_dict() for a in agents],
            "quick_replies": [q.to_dict() for q in quick_replies],
            "conversations": [c.to_dict(include_messages=False) for c in convs],
            "webhook_events": [e.to_dict() for e in events],
            "metrics": compute_metrics(),
        }
    )


@api_bp.get("/api/v1/metrics")
def get_metrics():
    return jsonify(compute_metrics())


@api_bp.get("/api/v1/conversations")
def list_conversations():
    status = request.args.get("status", "all").strip().lower()
    priority = request.args.get("priority", "all").strip().lower()
    search = request.args.get("q", "").strip()

    query = db.session.query(Conversation).join(Contact)
    if status in {"open", "pending", "resolved"}:
        query = query.filter(Conversation.status == status)
    if priority in {"urgent", "high", "normal", "low"}:
        query = query.filter(Conversation.priority == priority)
    if search:
        pattern = f"%{search}%"
        query = query.filter(
            or_(
                Contact.name.ilike(pattern),
                Contact.company.ilike(pattern),
                Contact.wa_id.ilike(pattern),
                Conversation.subject.ilike(pattern),
                Conversation.last_message_preview.ilike(pattern),
            )
        )

    convs = query.order_by(Conversation.last_message_at.desc()).limit(100).all()
    return jsonify({"conversations": [c.to_dict(include_messages=False) for c in convs]})


@api_bp.get("/api/v1/conversations/<int:conv_id>")
def get_conversation(conv_id: int):
    conv = db.session.get(Conversation, conv_id)
    if not conv:
        return jsonify({"error": "Conversation not found"}), 404

    if request.args.get("mark_read", "false").lower() == "true" and conv.unread_count > 0:
        conv.unread_count = 0
        db.session.commit()
        socketio.emit("conversation:updated", conv.to_dict(include_messages=False), room="inbox")

    return jsonify(conv.to_dict(include_messages=True))


@api_bp.patch("/api/v1/conversations/<int:conv_id>")
def update_conversation(conv_id: int):
    conv = db.session.get(Conversation, conv_id)
    if not conv:
        return jsonify({"error": "Conversation not found"}), 404

    data = request.get_json(silent=True) or {}
    denied = _authorize_ticket_action(conv, "patch", data)
    if denied:
        return jsonify(denied[0]), denied[1]
    if "status" in data and data["status"] in {"open", "pending", "resolved"}:
        conv.status = data["status"]
    if "priority" in data and data["priority"] in {"urgent", "high", "normal", "low"}:
        conv.priority = data["priority"]
    if "assigned_agent_id" in data:
        agent_id = data["assigned_agent_id"]
        if agent_id is None or agent_id == "":
            conv.assigned_agent_id = None
        else:
            agent = db.session.get(Agent, int(agent_id))
            if not agent:
                return jsonify({"error": "Agent not found"}), 400
            conv.assigned_agent_id = agent.id
    if "tags" in data and isinstance(data["tags"], list):
        conv.tags = [str(t) for t in data["tags"]]
    if "unread_count" in data:
        conv.unread_count = max(0, int(data["unread_count"]))

    db.session.commit()
    conv_dict = conv.to_dict(include_messages=False)
    socketio.emit("conversation:updated", conv_dict, room="inbox")
    return jsonify(conv_dict)


@api_bp.post("/api/v1/conversations/<int:conv_id>/messages")
def send_agent_message(conv_id: int):
    limited = _check_rate_limit()
    if limited:
        return jsonify(limited[0]), limited[1]

    conv = db.session.get(Conversation, conv_id)
    if not conv:
        return jsonify({"error": "Conversation not found"}), 404

    data = request.get_json(silent=True) or {}
    body = str(data.get("body", "")).strip()
    if not body:
        return jsonify({"error": "Message body is required"}), 400
    if len(body) > 2000:
        return jsonify({"error": "Message exceeds 2,000 characters"}), 400

    direction = str(data.get("direction", "outbound")).strip()
    if direction not in {"outbound", "internal_note"}:
        return jsonify({"error": "direction must be 'outbound' or 'internal_note'"}), 400

    denied = _authorize_ticket_action(conv, direction)
    if denied:
        return jsonify(denied[0]), denied[1]

    _, _, actor_name = _resolve_actor()
    sender_name = str(data.get("sender_name", "")).strip()
    if not sender_name:
        sender_name = actor_name or (conv.assigned_agent.name if conv.assigned_agent else "Support Agent")

    now = utcnow()
    msg_status = "delivered" if (direction == "outbound" and current_app.config.get("DEMO_SIMULATION_MODE")) else "sent"
    msg = Message(
        conversation_id=conv.id,
        direction=direction,
        sender_name=sender_name[:100],
        body=body,
        status=msg_status,
        created_at=now,
    )
    db.session.add(msg)

    conv.unread_count = 0
    if direction == "outbound":
        conv.last_message_preview = body[:220]
        conv.last_message_at = now
        if conv.first_response_sec is None:
            created = conv.created_at
            if created.tzinfo is None:
                delta = (now.replace(tzinfo=None) - created).total_seconds()
            else:
                delta = (now - created).total_seconds()
            conv.first_response_sec = max(1, int(delta))

    db.session.commit()

    msg_dict = msg.to_dict()
    conv_dict = conv.to_dict(include_messages=False)
    socketio.emit("message:new", msg_dict, room="inbox")
    socketio.emit("conversation:updated", conv_dict, room="inbox")
    return jsonify({"message": msg_dict, "conversation": conv_dict}), 201


@api_bp.get("/api/v1/webhooks/whatsapp")
def verify_whatsapp_webhook():
    """Meta WhatsApp Cloud API verification challenge handshake."""
    mode = request.args.get("hub.mode", "")
    token = request.args.get("hub.verify_token", "")
    challenge = request.args.get("hub.challenge", "")
    expected_token = str(current_app.config.get("WHATSAPP_VERIFY_TOKEN", ""))

    if mode == "subscribe" and token and token == expected_token:
        return Response(challenge, status=200, mimetype="text/plain")
    return jsonify({"error": "Webhook verification failed"}), 403


@api_bp.post("/api/v1/webhooks/whatsapp")
def receive_whatsapp_webhook():
    """Process inbound WhatsApp Cloud API webhook with HMAC-SHA256 & idempotency."""
    limited = _check_rate_limit()
    if limited:
        return jsonify(limited[0]), limited[1]

    raw_body = request.get_data()
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Invalid JSON webhook payload"}), 400

    sig_header = request.headers.get("X-Hub-Signature-256")
    result, status_code = process_whatsapp_webhook(
        payload=payload,
        raw_body=raw_body,
        signature_header=sig_header,
        provider="whatsapp_cloud",
    )
    return jsonify(result), status_code


@api_bp.post("/api/v1/simulator/inbound")
def simulate_whatsapp_inbound():
    """Simulate an inbound WhatsApp customer message through the real signed webhook pipeline."""
    if not current_app.config.get("DEMO_SIMULATION_MODE"):
        return jsonify({"error": "Simulator is disabled outside DEMO_SIMULATION_MODE"}), 403

    limited = _check_rate_limit()
    if limited:
        return jsonify(limited[0]), limited[1]

    data = request.get_json(silent=True) or {}
    wa_id = str(data.get("wa_id", "15550100199")).strip()[:32]
    contact_name = str(data.get("contact_name", "Demo Visitor")).strip()[:100]
    text_body = str(data.get("text", "")).strip()
    message_id = data.get("message_id")

    if not text_body:
        return jsonify({"error": "text is required"}), 400
    if len(text_body) > 1500:
        return jsonify({"error": "text exceeds 1,500 characters"}), 400

    payload = build_simulated_whatsapp_payload(
        wa_id=wa_id,
        contact_name=contact_name,
        text=text_body,
        message_id=str(message_id) if message_id else None,
    )
    raw_body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sig = compute_hmac_signature(raw_body, str(current_app.config.get("WHATSAPP_APP_SECRET", "")))

    result, status_code = process_whatsapp_webhook(
        payload=payload,
        raw_body=raw_body,
        signature_header=sig,
        provider="whatsapp_simulator",
    )
    return jsonify(result), status_code


@api_bp.get("/api/v1/webhooks/events")
def list_webhook_events():
    events = db.session.query(WebhookEvent).order_by(WebhookEvent.id.desc()).limit(30).all()
    return jsonify({"events": [e.to_dict() for e in events]})


@api_bp.post("/api/v1/demo/reset")
def reset_demo():
    if not current_app.config.get("DEMO_SIMULATION_MODE"):
        return jsonify({"error": "Demo reset is disabled in live mode"}), 403
    role, _, _ = _resolve_actor()
    if role != "admin":
        return jsonify({"error": "403 Forbidden: Only 'admin' role can reset the demo database.", "code": "RBAC_ADMIN_ONLY"}), 403
    summary = seed_demo_data(force=True)
    socketio.emit("demo:reset", summary, room="inbox")
    return jsonify({"status": "ok", "seeded": summary})
