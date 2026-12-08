"""Idempotent fictitious demo data seeder for Support Platform."""

from __future__ import annotations

import json
from datetime import timedelta

from support_platform.extensions import db
from support_platform.models import (
    Agent,
    Contact,
    Conversation,
    Message,
    QuickReply,
    WebhookEvent,
    utcnow,
)


def seed_demo_data(force: bool = False) -> dict[str, int]:
    """Populate realistic fictitious WhatsApp support conversations if DB is empty or force=True."""
    if not force and db.session.query(Agent).count() > 0:
        return {
            "agents": db.session.query(Agent).count(),
            "conversations": db.session.query(Conversation).count(),
            "messages": db.session.query(Message).count(),
        }

    if force:
        db.session.query(Message).delete()
        db.session.query(WebhookEvent).delete()
        db.session.query(Conversation).delete()
        db.session.query(Contact).delete()
        db.session.query(QuickReply).delete()
        db.session.query(Agent).delete()
        db.session.commit()

    now = utcnow()

    agents = [
        Agent(name="Elena Morales", email="elena@demo.edmarod.com", role="admin", avatar_color="#22c55e", online=True),
        Agent(name="Carlos Vega", email="carlos@demo.edmarod.com", role="agent", avatar_color="#38bdf8", online=True),
        Agent(name="Sofia Navarro", email="sofia@demo.edmarod.com", role="agent", avatar_color="#a78bfa", online=False),
    ]
    db.session.add_all(agents)
    db.session.flush()

    quick_replies = [
        QuickReply(
            shortcut="/greeting",
            title="Welcome & SLA",
            body="Hola! Gracias por escribir a soporte de DemoCorp. Ya estoy revisando tu caso y te respondo en menos de 2 minutos.",
        ),
        QuickReply(
            shortcut="/refund",
            title="Refund Processing",
            body="Hemos iniciado el reembolso de tu factura. Recibirás el comprobante por correo y el abono en 3-5 días hábiles.",
        ),
        QuickReply(
            shortcut="/shipping",
            title="Order Tracking",
            body="Tu pedido ya salió de nuestra bodega principal y se encuentra en tránsito. Te comparto el número de guía actualizado.",
        ),
        QuickReply(
            shortcut="/escalate",
            title="Escalate to L2 Engineering",
            body="Escalé este incidente a nuestro equipo de Ingeniería Nivel 2 con prioridad alta. Te mantendré informado por este mismo hilo.",
        ),
        QuickReply(
            shortcut="/resolved",
            title="Close Conversation",
            body="Me alegra confirmar que quedó resuelto. Cierro este ticket por ahora — si necesitas algo más, solo respóndeme aquí.",
        ),
    ]
    db.session.add_all(quick_replies)

    demo_threads = [
        {
            "wa_id": "15550100101",
            "name": "Camila Rojas",
            "company": "Norte Logistics SAS",
            "tier": "enterprise",
            "status": "open",
            "priority": "urgent",
            "subject": "Webhook API returning 502 on checkout",
            "tags": ["outage", "enterprise", "api"],
            "agent": agents[0],
            "unread": 2,
            "first_resp": 42,
            "sla_delta_min": 18,
            "messages": [
                ("inbound", "Camila Rojas", "Hola equipo, urgente: nuestro webhook de checkout empezó a recibir 502 hace 10 minutos.", -24, "read", "wamid.demo.001"),
                ("outbound", "Elena Morales", "Hola Camila! Ya lo tomé con prioridad urgente. ¿Puedes confirmarme si ocurre en producción o sandbox?", -23, "read", None),
                ("internal_note", "Elena Morales", "Revisé logs del gateway: spike de latencia en región us-east, mitigando pool.", -19, "sent", None),
                ("inbound", "Camila Rojas", "Es en producción, ID de cuenta ENT-4092. Tenemos 35 pedidos en cola.", -6, "received", "wamid.demo.002"),
            ],
        },
        {
            "wa_id": "15550100102",
            "name": "Mateo Delgado",
            "company": "Studio Kora",
            "tier": "pro",
            "status": "open",
            "priority": "high",
            "subject": "Duplicate charge on invoice #INV-8841",
            "tags": ["billing", "refund"],
            "agent": agents[1],
            "unread": 1,
            "first_resp": 95,
            "sla_delta_min": 45,
            "messages": [
                ("inbound", "Mateo Delgado", "Buenos días, me aparece un cobro duplicado en la factura INV-8841 por $149 USD.", -55, "read", "wamid.demo.003"),
                ("outbound", "Carlos Vega", "Hola Mateo, lamento el inconveniente. Ya veo ambos cargos en Stripe, estoy validando el segundo para revertirlo hoy mismo.", -53, "delivered", None),
                ("inbound", "Mateo Delgado", "Perfecto, ¿me avisas por aquí cuando quede emitida la nota crédito?", -14, "received", "wamid.demo.004"),
            ],
        },
        {
            "wa_id": "15550100103",
            "name": "Lucia Mendoza",
            "company": "Verde Market",
            "tier": "standard",
            "status": "pending",
            "priority": "normal",
            "subject": "Order #ORD-99214 delivery address change",
            "tags": ["shipping"],
            "agent": agents[1],
            "unread": 0,
            "first_resp": 68,
            "sla_delta_min": 110,
            "messages": [
                ("inbound", "Lucia Mendoza", "Hola! ¿Todavía puedo cambiar la dirección de entrega del pedido ORD-99214?", -140, "read", "wamid.demo.005"),
                ("outbound", "Carlos Vega", "Hola Lucía! Sí, aún está en preparación. Compárteme la nueva dirección y código postal por favor.", -138, "read", None),
            ],
        },
        {
            "wa_id": "15550100104",
            "name": "Diego Herrera",
            "company": "FinTech Andina",
            "tier": "enterprise",
            "status": "open",
            "priority": "normal",
            "subject": "Add 5 new WhatsApp agent seats",
            "tags": ["account", "enterprise"],
            "agent": None,
            "unread": 1,
            "first_resp": None,
            "sla_delta_min": 32,
            "messages": [
                ("inbound", "Diego Herrera", "Hola, queremos ampliar nuestro plan con 5 asientos adicionales de agentes para el lunes.", -18, "received", "wamid.demo.006"),
            ],
        },
        {
            "wa_id": "15550100105",
            "name": "Valeria Castro",
            "company": "Cafetal Direct",
            "tier": "pro",
            "status": "resolved",
            "priority": "low",
            "subject": "Reset MFA authenticator for admin user",
            "tags": ["account", "security"],
            "agent": agents[0],
            "unread": 0,
            "first_resp": 54,
            "sla_delta_min": 240,
            "messages": [
                ("inbound", "Valeria Castro", "Cambié de celular y necesito reiniciar mi autenticador 2FA.", -320, "read", "wamid.demo.007"),
                ("outbound", "Elena Morales", "Listo Valeria, tras validar tu identidad envié un enlace seguro de reconfiguración a tu correo corporativo.", -319, "read", None),
                ("inbound", "Valeria Castro", "Súper rápido, ya pude ingresar. Mil gracias!", -310, "read", "wamid.demo.008"),
            ],
        },
    ]

    for item in demo_threads:
        contact = Contact(
            wa_id=item["wa_id"],
            name=item["name"],
            company=item["company"],
            tier=item["tier"],
        )
        db.session.add(contact)
        db.session.flush()

        last_msg_text = item["messages"][-1][2]
        last_offset = item["messages"][-1][3]
        conv = Conversation(
            contact_id=contact.id,
            assigned_agent_id=item["agent"].id if item["agent"] else None,
            status=item["status"],
            priority=item["priority"],
            subject=item["subject"],
            unread_count=item["unread"],
            first_response_sec=item["first_resp"],
            sla_due_at=now + timedelta(minutes=item["sla_delta_min"]),
            last_message_preview=last_msg_text[:220],
            last_message_at=now + timedelta(minutes=last_offset),
            created_at=now + timedelta(minutes=item["messages"][0][3]),
        )
        conv.tags = item["tags"]
        db.session.add(conv)
        db.session.flush()

        for direction, sender, body, offset_min, status, ext_id in item["messages"]:
            msg = Message(
                conversation_id=conv.id,
                external_message_id=ext_id,
                direction=direction,
                sender_name=sender,
                body=body,
                status=status,
                created_at=now + timedelta(minutes=offset_min),
            )
            db.session.add(msg)

            if ext_id and offset_min > -60:
                sample_payload = {
                    "object": "whatsapp_business_account",
                    "entry": [
                        {
                            "id": "DEMO_WABA_ID",
                            "changes": [
                                {
                                    "field": "messages",
                                    "value": {
                                        "messaging_product": "whatsapp",
                                        "contacts": [{"wa_id": item["wa_id"], "profile": {"name": item["name"]}}],
                                        "messages": [
                                            {
                                                "id": ext_id,
                                                "from": item["wa_id"],
                                                "type": "text",
                                                "text": {"body": body},
                                            }
                                        ],
                                    },
                                }
                            ],
                        }
                    ],
                }
                db.session.add(
                    WebhookEvent(
                        external_id=ext_id,
                        provider="whatsapp_simulator",
                        event_type="message.inbound",
                        signature_valid=True,
                        deduplicated=False,
                        processed_ms=4,
                        payload_json=json.dumps(sample_payload),
                        created_at=now + timedelta(minutes=offset_min),
                    )
                )

    db.session.commit()
    return {
        "agents": db.session.query(Agent).count(),
        "conversations": db.session.query(Conversation).count(),
        "messages": db.session.query(Message).count(),
    }
