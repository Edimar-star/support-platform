#!/usr/bin/env bash
# ==============================================================================
# Inicializa el rol aislado 'support_user' y la base 'support_platform' en edmarod-postgres
# Uso: SUPPORT_DB_PASSWORD='...' ./scripts/init-support-db.sh
# ==============================================================================
set -euo pipefail

PG_CONTAINER="${PG_CONTAINER:-edmarod-postgres}"
PG_SUPERUSER="${POSTGRES_SUPERUSER:-postgres}"
DB_NAME="${SUPPORT_DB_NAME:-support_platform}"
DB_USER="${SUPPORT_DB_USER:-support_user}"
DB_PASS="${SUPPORT_DB_PASSWORD:?SUPPORT_DB_PASSWORD is required}"

echo "[1/2] Creando rol aislado '${DB_USER}'..."
docker exec -i "${PG_CONTAINER}" psql -U "${PG_SUPERUSER}" -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE ${DB_USER} WITH PASSWORD '${DB_PASS}';
  END IF;
END
\$\$;
SQL

echo "[2/2] Creando base de datos '${DB_NAME}' con privilegios aislados..."
docker exec "${PG_CONTAINER}" psql -U "${PG_SUPERUSER}" -tc \
  "SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}'" | grep -q 1 || \
  docker exec "${PG_CONTAINER}" psql -U "${PG_SUPERUSER}" -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"

docker exec "${PG_CONTAINER}" psql -U "${PG_SUPERUSER}" -c "REVOKE ALL ON DATABASE ${DB_NAME} FROM PUBLIC;"
docker exec "${PG_CONTAINER}" psql -U "${PG_SUPERUSER}" -c "GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};"

echo "OK: Base de datos '${DB_NAME}' lista para el rol '${DB_USER}'."
