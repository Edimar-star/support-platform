"""SQLAlchemy 2.x relational models for the WhatsApp / Support Platform."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from support_platform.extensions import db


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc).isoformat()
    return dt.isoformat()


class Agent(db.Model):
    __tablename__ = "agents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    email: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    role: Mapped[str] = mapped_column(String(24), default="agent", nullable=False)
    avatar_color: Mapped[str] = mapped_column(String(16), default="#38bdf8", nullable=False)
    online: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "email": self.email,
            "role": self.role,
            "avatar_color": self.avatar_color,
            "online": self.online,
        }


class Contact(db.Model):
    __tablename__ = "contacts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    wa_id: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    company: Mapped[str] = mapped_column(String(100), default="Demo Customer", nullable=False)
    tier: Mapped[str] = mapped_column(String(24), default="standard", nullable=False)
    language: Mapped[str] = mapped_column(String(16), default="es", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "wa_id": self.wa_id,
            "name": self.name,
            "company": self.company,
            "tier": self.tier,
            "language": self.language,
            "created_at": _iso(self.created_at),
        }


class Conversation(db.Model):
    __tablename__ = "conversations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    contact_id: Mapped[int] = mapped_column(ForeignKey("contacts.id", ondelete="CASCADE"), nullable=False, index=True)
    assigned_agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="open", nullable=False, index=True)
    priority: Mapped[str] = mapped_column(String(20), default="normal", nullable=False, index=True)
    subject: Mapped[str] = mapped_column(String(160), default="WhatsApp Support Inquiry", nullable=False)
    channel: Mapped[str] = mapped_column(String(24), default="whatsapp", nullable=False)
    tags_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    unread_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    sla_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    first_response_sec: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_message_preview: Mapped[str] = mapped_column(String(240), default="", nullable=False)
    last_message_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    contact: Mapped[Contact] = relationship("Contact", lazy="joined")
    assigned_agent: Mapped[Agent | None] = relationship("Agent", lazy="joined")
    messages: Mapped[list["Message"]] = relationship(
        "Message",
        back_populates="conversation",
        cascade="all, delete-orphan",
        order_by="Message.id.asc()",
    )

    @property
    def tags(self) -> list[str]:
        try:
            data = json.loads(self.tags_json or "[]")
            return data if isinstance(data, list) else []
        except json.JSONDecodeError:
            return []

    @tags.setter
    def tags(self, value: list[str]) -> None:
        cleaned = sorted({str(t).strip().lower()[:24] for t in value if str(t).strip()})
        self.tags_json = json.dumps(cleaned)

    def to_dict(self, include_messages: bool = False) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "status": self.status,
            "priority": self.priority,
            "subject": self.subject,
            "channel": self.channel,
            "tags": self.tags,
            "unread_count": self.unread_count,
            "sla_due_at": _iso(self.sla_due_at),
            "first_response_sec": self.first_response_sec,
            "last_message_preview": self.last_message_preview,
            "last_message_at": _iso(self.last_message_at),
            "created_at": _iso(self.created_at),
            "contact": self.contact.to_dict() if self.contact else None,
            "assigned_agent": self.assigned_agent.to_dict() if self.assigned_agent else None,
            "assigned_agent_id": self.assigned_agent_id,
        }
        if include_messages:
            payload["messages"] = [m.to_dict() for m in self.messages]
        return payload


class Message(db.Model):
    __tablename__ = "messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    external_message_id: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True, index=True)
    direction: Mapped[str] = mapped_column(String(20), nullable=False)  # inbound | outbound | internal_note
    sender_name: Mapped[str] = mapped_column(String(100), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="sent", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    conversation: Mapped[Conversation] = relationship("Conversation", back_populates="messages")

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "conversation_id": self.conversation_id,
            "external_message_id": self.external_message_id,
            "direction": self.direction,
            "sender_name": self.sender_name,
            "body": self.body,
            "status": self.status,
            "created_at": _iso(self.created_at),
        }


class WebhookEvent(db.Model):
    __tablename__ = "webhook_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    external_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    provider: Mapped[str] = mapped_column(String(32), default="whatsapp_cloud", nullable=False)
    event_type: Mapped[str] = mapped_column(String(32), default="message.inbound", nullable=False)
    signature_valid: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    deduplicated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    processed_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    def to_dict(self) -> dict[str, Any]:
        try:
            parsed = json.loads(self.payload_json)
        except json.JSONDecodeError:
            parsed = {"raw": self.payload_json}
        return {
            "id": self.id,
            "external_id": self.external_id,
            "provider": self.provider,
            "event_type": self.event_type,
            "signature_valid": self.signature_valid,
            "deduplicated": self.deduplicated,
            "processed_ms": self.processed_ms,
            "payload": parsed,
            "created_at": _iso(self.created_at),
        }


class QuickReply(db.Model):
    __tablename__ = "quick_replies"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    shortcut: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)
    title: Mapped[str] = mapped_column(String(80), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "shortcut": self.shortcut,
            "title": self.title,
            "body": self.body,
        }
