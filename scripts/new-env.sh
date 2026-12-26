#!/usr/bin/env bash
# Writes a .env with new random secrets, for the pipeline or a new computer. Never replaces an existing one.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -e .env ] && { echo ".env exists already; nothing changed"; exit 0; }
secret() { openssl rand -hex 32; }
umask 077
cat > .env <<EOF
OWNER_DB_PASSWORD=$(openssl rand -hex 16)
APP_DB_PASSWORD=$(openssl rand -hex 16)
JWT_SECRET=$(secret)
ANALYTICS_KEY=$(secret)
AI_KEY=$(secret)
AI_PROVIDER=${AI_PROVIDER:-mock}
AI_QUESTIONS_PER_10_MINUTES=500
PARTNER_KEY=$(secret)
WEBHOOK_SECRET=$(secret)
DEMO_PASSWORD=$(openssl rand -hex 12)
COOKIE_SECURE=false
EOF
echo ".env written with new secrets"
