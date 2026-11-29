# WhatsApp / Support Platform

- **Dominio:** `https://support.edmarod.com`
- **Fase:** Fase 6
- **Hosting:** VPS (Coolify + Docker + PostgreSQL + Socket.IO)

## Resumen

Plataforma de soporte y mensajeria en tiempo real (React, TypeScript, Flask, SQLAlchemy, PostgreSQL, Socket.IO). Demo publica en modo simulado con reseteo periodico.

## Estandar de despliegue (edmarod.com)

- Endpoint de salud obligatorio: `GET /health` (HTTP 200)
- Secretos gestionados fuera de Git (ver `.env.example`)
- Imagenes publicadas en GHCR con tags inmutables `sha-<commit>` (cuando aplica VPS)
