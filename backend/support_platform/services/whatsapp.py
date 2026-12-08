"""WhatsApp Cloud API webhook verification, HMAC signing, idempotency, and auto-triage."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import uuid
from datetime import timedelta
from typing import Any

from flask import current_app

from support_platform.extensions import db, socketio
from support_platform.models import Contact, Conversation, Message, WebhookEvent, utcnow


def compute_hmac_signature(raw_body: bytes, app_secret: str) -> str:
    digest = hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def verify_hmac_signature(raw_body: bytes, signature_header: str | None, app_secret: str) -> bool:
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = compute_hmac_signature(raw_body, app_secret)
    return hmac.compare_digest(expected, signature_header.strip())


def auto_triage(text: str) -> tuple[str, list[str]]:
    """Derive initial priority and tags from inbound customer message text."""
    lower = text.lower()
    tags: list[str] = []
    priority = "normal"

    if any(k in lower for k in ("urgent", "urgente", "outage", "down", "caido", "caído", "502", "500", "emergencia")):
        priority = "urgent"
        tags.append("outage")
    elif any(k in lower for k in ("refund", "reembolso", "cobro", "factura", "invoice", "billing", "pago", "doble")):
        priority = "high"
        tags.append("billing")

    if any(k in lower for k in ("pedido", "envio", "envío", "order", "shipping", "entrega", "guia", "guía")):
        tags.append("shipping")
    if any(k in lower for k in ("password", "contraseña", "mfa", "2fa", "cuenta", "login", "acceso")):
        tags.append("account")

    if not tags:
        tags.append("general")
    return priority, sorted(set(tags))


def build_simulated_whatsapp_payload(
    *,
    wa_id: str,
    contact_name: str,
    text: str,
    message_id: str | None = None,
) -> dict[str, Any]:
    """Build an authentic Meta WhatsApp Cloud API v20+ inbound webhook JSON payload."""
    wamid = message_id or f"wamid.sim.{uuid.uuid4().hex[:14]}"
    ts = str(int(time.time()))
    return {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "DEMO_WABA_EDMAROD",
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "messaging_product": "whatsapp",
                            "metadata": {
                                "display_phone_number": "+1 555-019-9900",
                                "phone_number_id": "DEMO_PHONE_ID_01",
                            },
                            "contacts": [
                                {
                                    "wa_id": wa_id,
                                    "profile": {"name": contact_name},
                                }
                            ],
                            "messages": [
                                {
                                    "from": wa_id,
                                    "id": wamid,
                                    "timestamp": ts,
                                    "type": "text",
                                    "text": {"body": text},
                                }
                            ],
                        },
                    }
                ],
            }
        ],
    }


def process_whatsapp_webhook(
    *,
    payload: dict[str, Any],
    raw_body: bytes,
    signature_header: str | None,
    provider: str = "whatsapp_cloud",
) -> tuple[dict[str, Any], int]:
    """Validate HMAC, enforce idempotency, persist to PostgreSQL, and emit Socket.IO events."""
    t0 = time.perf_counter()
    demo_mode: bool = bool(current_app.config.get("DEMO_SIMULATION_MODE", True))
    app_secret: str = str(current_app.config.get("WHATSAPP_APP_SECRET", ""))

    sig_valid = verify_hmac_signature(raw_body, signature_header, app_secret)
    if not sig_valid and not demo_mode:
        return {"error": "Invalid X-Hub-Signature-256 HMAC signature"}, 401
    if signature_header is not None and not sig_valid:
        return {"error": "Provided X-Hub-Signature-256 signature failed verification"}, 401

    if payload.get("object") != "whatsapp_business_account":
        return {"error": "Unsupported webhook object type"}, 400

    processed_messages: list[dict[str, Any]] = []
    deduplicated_ids: list[str] = []

    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            contacts_map = {
                c.get("wa_id"): c.get("profile", {}).get("name", "WhatsApp Customer")
                for c in value.get("contacts", [])
                if c.get("wa_id")
            }
            for raw_msg in value.get("messages", []):
                wamid = str(raw_msg.get("id") or f"wamid.gen.{uuid.uuid4().hex[:12]}")
                wa_id = str(raw_msg.get("from") or "").strip()
                msg_type = raw_msg.get("type", "text")
                body = (
                    raw_msg.get("text", {}).get("body", "")
                    if msg_type == "text"
                    else f"[{msg_type} attachment]"
                ).strip()

                if not wa_id or not body:
                    continue

                # Idempotency check via unique external_message_id
                existing = db.session.query(Message).filter_by(external_message_id=wamid).first()
                elapsed_ms = max(1, int((time.perf_counter() - t0) * 1000))
                if existing:
                    event = WebhookEvent(
                        external_id=wamid,
                        provider=provider,
                        event_type="message.duplicate",
                        signature_valid=sig_valid,
                        deduplicated=True,
                        processed_ms=elapsed_ms,
                        payload_json=json.dumps(payload),
                    )
                    db.session.add(event)
                    db.session.commit()
                    deduplicated_ids.append(wamid)
                    socketio.emit("webhook:received", event.to_dict(), room="inbox")
                    continue

                contact_name = contacts_map.get(wa_id, f"Customer {wa_id[-4:]}")
                contact = db.session.query(Contact).filter_by(wa_id=wa_id).first()
                if not contact:
                    contact = Contact(
                        wa_id=wa_id,
                        name=contact_name[:100],
                        company="WhatsApp Inbound",
                        tier="standard",
                    )
                    db.session.add(contact)
                    db.session.flush()

                # Attach to latest non-resolved conversation or create a new one
                conv = (
                    db.session.query(Conversation)
                    .filter(Conversation.contact_id == contact.id, Conversation.status != "resolved")
                    .order_by(Conversation.last_message_at.desc())
                    .first()
                )
                inferred_priority, inferred_tags = auto_triage(body)
                now = utcnow()
                if not conv:
                    conv = Conversation(
                        contact_id=contact.id,
                        status="open",
                        priority=inferred_priority,
                        subject=body[:90],
                        channel="whatsapp",
                        unread_count=1,
                        sla_due_at=now + timedelta(minutes=30 if inferred_priority == "urgent" else 90),
                        last_message_preview=body[:220],
                        last_message_at=now,
                    )
                    conv.tags = inferred_tags
                    db.session.add(conv)
                    db.session.flush()
                else:
                    conv.unread_count += 1
                    conv.last_message_preview = body[:220]
                    conv.last_message_at = now
                    if inferred_priority == "urgent":
                        conv.priority = "urgent"
                    conv.tags = list(set(conv.tags + inferred_tags))

                msg = Message(
                    conversation_id=conv.id,
                    external_message_id=wamid,
                    direction="inbound",
                    sender_name=contact.name,
                    body=body[:2000],
                    status="received",
                    created_at=now,
                )
                db.session.add(msg)

                elapsed_ms = max(1, int((time.perf_counter() - t0) * 1000))
                event = WebhookEvent(
                    external_id=wamid,
                    provider=provider,
                    event_type="message.inbound",
                    signature_valid=sig_valid,
                    deduplicated=False,
                    processed_ms=elapsed_ms,
                    payload_json=json.dumps(payload),
                )
                db.session.add(event)
                db.session.commit()

                msg_dict = msg.to_dict()
                conv_dict = conv.to_dict(include_messages=False)
                ev_dict = event.to_dict()

                socketio.emit("message:new", msg_dict, room="inbox")
                socketio.emit("conversation:updated", conv_dict, room="inbox")
                socketio.emit("webhook:received", ev_dict, room="inbox")
                processed_messages.append({"message": msg_dict, "conversation_id": conv.id, "webhook_event": ev_dict})

    return {
        "status": "ok",
        "processed_count": len(processed_messages),
        "deduplicated_ids": deduplicated_ids,
        "messages": processed_messages,
    }, 200
