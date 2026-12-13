"""End-to-end pytest suite for Support Platform (SQLAlchemy, HMAC Webhooks, Socket.IO, REST)."""

from __future__ import annotations

import json

import pytest

from support_platform.app import create_app
from support_platform.extensions import db, socketio
from support_platform.services.whatsapp import (
    build_simulated_whatsapp_payload,
    compute_hmac_signature,
)


@pytest.fixture()
def app():
    application = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
            "SOCKETIO_ASYNC_MODE": "threading",
            "REDIS_URL": "",
            "DEMO_SIMULATION_MODE": True,
            "WHATSAPP_VERIFY_TOKEN": "test-verify-token",
            "WHATSAPP_APP_SECRET": "test-hmac-secret",
        }
    )
    yield application
    with application.app_context():
        db.session.remove()
        db.drop_all()


@pytest.fixture()
def client(app):
    return app.test_client()


def test_health_and_bootstrap_seed(client):
    health = client.get("/health")
    assert health.status_code == 200
    body = health.get_json()
    assert body["status"] == "ok"
    assert body["conversations"] == 5
    assert body["mode"] == "simulation"

    boot = client.get("/api/v1/bootstrap")
    assert boot.status_code == 200
    data = boot.get_json()
    assert len(data["agents"]) == 3
    assert len(data["quick_replies"]) == 5
    assert len(data["conversations"]) == 5
    assert data["metrics"]["open_conversations"] == 3


def test_whatsapp_webhook_verification_handshake(client):
    ok = client.get(
        "/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=CHALLENGE_123"
    )
    assert ok.status_code == 200
    assert ok.get_data(as_text=True) == "CHALLENGE_123"

    bad = client.get(
        "/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=CHALLENGE_123"
    )
    assert bad.status_code == 403


def test_whatsapp_hmac_signature_validation_and_idempotency(client):
    payload = build_simulated_whatsapp_payload(
        wa_id="15550109999",
        contact_name="Sofia QA",
        text="URGENTE: error 502 en API de pagos en producción",
        message_id="wamid.test.unique.001",
    )
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")

    # 1. Invalid HMAC signature must be rejected with 401
    bad_resp = client.post(
        "/api/v1/webhooks/whatsapp",
        data=raw,
        content_type="application/json",
        headers={"X-Hub-Signature-256": "sha256=deadbeef"},
    )
    assert bad_resp.status_code == 401

    # 2. Valid HMAC signature succeeds and auto-triages as urgent + outage
    valid_sig = compute_hmac_signature(raw, "test-hmac-secret")
    ok_resp = client.post(
        "/api/v1/webhooks/whatsapp",
        data=raw,
        content_type="application/json",
        headers={"X-Hub-Signature-256": valid_sig},
    )
    assert ok_resp.status_code == 200
    ok_data = ok_resp.get_json()
    assert ok_data["processed_count"] == 1
    assert ok_data["deduplicated_ids"] == []

    conv_id = ok_data["messages"][0]["conversation_id"]
    conv = client.get(f"/api/v1/conversations/{conv_id}").get_json()
    assert conv["priority"] == "urgent"
    assert "outage" in conv["tags"]

    # 3. Replay of same wamid is deduplicated without adding duplicate messages
    dup_resp = client.post(
        "/api/v1/webhooks/whatsapp",
        data=raw,
        content_type="application/json",
        headers={"X-Hub-Signature-256": valid_sig},
    )
    assert dup_resp.status_code == 200
    dup_data = dup_resp.get_json()
    assert dup_data["processed_count"] == 0
    assert dup_data["deduplicated_ids"] == ["wamid.test.unique.001"]

    conv_after = client.get(f"/api/v1/conversations/{conv_id}").get_json()
    assert len(conv_after["messages"]) == 1


def test_agent_reply_internal_note_and_socketio_events(app, client):
    sio_client = socketio.test_client(app)
    assert sio_client.is_connected()
    received_init = sio_client.get_received()
    assert any(ev["name"] == "connected" for ev in received_init)

    convs = client.get("/api/v1/conversations").get_json()["conversations"]
    conv_id = convs[0]["id"]

    # Send outbound agent reply
    reply = client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"body": "Hola! Ya lo estamos resolviendo.", "direction": "outbound"},
    )
    assert reply.status_code == 201
    assert reply.get_json()["message"]["direction"] == "outbound"

    # Send internal note
    note = client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"body": "Internal escalation note", "direction": "internal_note"},
    )
    assert note.status_code == 201
    assert note.get_json()["message"]["direction"] == "internal_note"

    events = sio_client.get_received()
    event_names = [ev["name"] for ev in events]
    assert "message:new" in event_names
    assert "conversation:updated" in event_names
    sio_client.disconnect()


def test_simulator_and_demo_reset(client):
    sim = client.post(
        "/api/v1/simulator/inbound",
        json={"wa_id": "15550108888", "contact_name": "Visitor Test", "text": "Need refund for billing"},
    )
    assert sim.status_code == 200
    assert sim.get_json()["processed_count"] == 1

    reset = client.post("/api/v1/demo/reset")
    assert reset.status_code == 200
    assert reset.get_json()["seeded"]["conversations"] == 5


def test_rbac_blocks_unauthorized_roles_from_editing_tickets(client):
    boot = client.get("/api/v1/bootstrap").get_json()
    agents_by_role = {a["role"]: a for a in boot["agents"]}
    admin = agents_by_role["admin"]
    agent = agents_by_role["agent"]
    viewer = agents_by_role["viewer"]

    admin_conv = next(c for c in boot["conversations"] if c["assigned_agent_id"] == admin["id"])
    agent_conv = next(c for c in boot["conversations"] if c["assigned_agent_id"] == agent["id"])

    # Viewer cannot edit ticket status or post messages or reset DB
    v_hdrs = {"X-Actor-Id": str(viewer["id"]), "X-Actor-Role": "admin"}  # even spoofed header is overridden by DB!
    assert client.patch(f"/api/v1/conversations/{admin_conv['id']}", json={"status": "resolved"}, headers=v_hdrs).status_code == 403
    assert client.post(f"/api/v1/conversations/{admin_conv['id']}/messages", json={"body": "hi", "direction": "outbound"}, headers=v_hdrs).status_code == 403
    assert client.post("/api/v1/demo/reset", headers=v_hdrs).status_code == 403

    # Agent cannot edit or reply publicly on Admin's ticket, but CAN post an internal team note
    a_hdrs = {"X-Actor-Id": str(agent["id"]), "X-Actor-Role": "agent"}
    assert client.patch(f"/api/v1/conversations/{admin_conv['id']}", json={"priority": "low"}, headers=a_hdrs).status_code == 403
    assert client.post(f"/api/v1/conversations/{admin_conv['id']}/messages", json={"body": "hi", "direction": "outbound"}, headers=a_hdrs).status_code == 403
    assert client.post(f"/api/v1/conversations/{admin_conv['id']}/messages", json={"body": "internal handoff", "direction": "internal_note"}, headers=a_hdrs).status_code == 201

    # Agent CAN edit their own ticket, but cannot reassign it to another engineer
    assert client.patch(f"/api/v1/conversations/{agent_conv['id']}", json={"status": "pending"}, headers=a_hdrs).status_code == 200
    assert client.patch(f"/api/v1/conversations/{agent_conv['id']}", json={"assigned_agent_id": admin["id"]}, headers=a_hdrs).status_code == 403

    # Admin CAN edit and reassign any ticket
    adm_hdrs = {"X-Actor-Id": str(admin["id"]), "X-Actor-Role": "admin"}
    assert client.patch(f"/api/v1/conversations/{agent_conv['id']}", json={"assigned_agent_id": admin["id"]}, headers=adm_hdrs).status_code == 200
