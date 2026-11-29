# Contexto del Repositorio: `support-platform` (Ecosistema `edmarod.com`)

- **Rol:** Proyecto 5 — WhatsApp / Support Platform (support.edmarod.com).
- **Stack:** React, TypeScript, Flask, SQLAlchemy, PostgreSQL (unificado), Socket.IO.
- **Foco clave:** Demo pública en modo simulado (sin exponer cuentas reales de Meta/WhatsApp), GET /health y reseteo periódico de datos de prueba.
- **Docs bajo demanda:** README.md

## Reglas obligatorias (Gemini/Antigravity, Claude Code y OpenCode)
1. **Flujo Git estricto:** nunca trabajar directo sobre `main` ni modificar entornos `dev`/`prod` directamente. Crear rama (`feat/...`, `fix/...`, `docs/...`, `chore/...`) y abrir PR en GitHub.
2. **Commits atómicos y pequeños:** divide el trabajo en varios commits enfocados (< ~300 líneas de lógica por commit). Mensajes cortos en formato Conventional Commits (<=72 chars), ej.: `feat(support-platform): add health endpoint`.
3. **Seguridad:** jamás leer, imprimir ni commitear `.env`, secretos o datos reales de terceros.
4. **Ahorro de tokens:** lee solo los archivos necesarios para la tarea actual; ignora lockfiles, builds y datasets pesados.
5. **Trazabilidad:** al cerrar un hito o decisión importante, sugiere una breve actualización en `../docs-hub/content/build-log/`.
