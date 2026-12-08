# WhatsApp / Support Platform (`support.edmarod.com`)

Plataforma omnicanal de soporte al cliente en tiempo real construida con **React + TypeScript**, **Flask**, **SQLAlchemy 2.x**, **PostgreSQL**, **Redis** y **Socket.IO**, con pipeline de webhooks compatible con **WhatsApp Cloud API (Meta)**.

- **URL en vivo:** `https://support.edmarod.com`
- **Healthcheck:** `GET https://support.edmarod.com/health`
- **Hosting:** VPS Ubuntu 26.04 (Coolify + Docker multi-stage no-root + PostgreSQL aislado + Redis + Cloudflare Tunnel)

## Características clave

- **Inbox omnicanal en tiempo real (React + TS + Socket.IO):** cola filtrable por estado/prioridad/búsqueda, respuestas rápidas (`/`), notas internas privadas, asignación de agentes y métricas operativas en vivo.
- **Pipeline real de Webhooks WhatsApp Cloud API (`GET/POST /api/v1/webhooks/whatsapp`):**
  - Handshake de verificación Meta (`hub.verify_token` / `hub.challenge`).
  - Validación criptográfica HMAC-SHA256 (`X-Hub-Signature-256`).
  - Idempotencia estricta por `external_message_id` (`wamid`) evitando mensajes duplicados ante reintentos de Meta.
  - Auto-triage de prioridad (`urgent` / `high` / `normal`) y etiquetas por contenido.
- **Simulador de Cliente WhatsApp + Inspector de Webhooks:** mini-teléfono integrado en la UI que envía payloads Meta firmados con HMAC por el mismo pipeline real (`Webhook -> PostgreSQL -> Socket.IO -> Bandeja`) e incluye prueba en 1 clic de idempotencia ante webhooks duplicados.
- **Aislamiento y seguridad (ADR-002):** base dedicada `support_platform` con rol `support_user` en `edmarod-postgres`, rate-limiting en memoria (40 req/min por IP), contenedor no-root con `curl`, datos 100% ficticios y reseteo demo idempotente.
