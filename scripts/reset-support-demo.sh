#!/usr/bin/env bash
# ==============================================================================
# Reset diario de datos demo ficticios de Support Platform vía API interna o HTTPS
# Ejemplo cron (04:15 UTC):
#   15 4 * * * /opt/edmarod-platform/support-platform/scripts/reset-support-demo.sh >> /var/log/support-demo-reset.log 2>&1
# ==============================================================================
set -euo pipefail

TARGET_URL="${SUPPORT_RESET_URL:-https://support.edmarod.com/api/v1/demo/reset}"
echo "[$(date -u +%FT%TZ)] Reseteando datos demo en ${TARGET_URL}..."
curl -fsS -X POST "${TARGET_URL}"
echo ""
echo "[$(date -u +%FT%TZ)] OK: Reset demo completado."
