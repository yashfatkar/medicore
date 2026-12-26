#!/usr/bin/env bash
# Starts compose.prod.yaml on this computer and proves the promises of docs/deployment.md. For the pipeline and for Linux.
# It needs the four images, and it deletes the data of "medicore-prod" at the end.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEMO_PASSWORD=${DEMO_PASSWORD:-$(openssl rand -hex 12)}
dc() { docker compose -f compose.prod.yaml "$@"; }
site=https://localhost:8443
ok() { echo "  OK  $*"; }
bad() { echo " BAD  $*"; exit 1; }

[ -z "$(docker volume ls -q --filter name=medicore-prod_postgres-data)" ] || bad "There is a medicore-prod system on this computer already. This check would delete it"
trap 'code=$?; if [ $code -ne 0 ]; then dc ps -a; dc logs --no-color --tail 40; fi; dc --profile tools down --volumes >/dev/null 2>&1; rm -f /tmp/medicore-ca.crt; exit $code' EXIT
if [ ! -e secrets/jwt_secret ]; then docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work node:22-slim node scripts/new-secrets.mjs; fi

echo "Start"
dc up -d --no-build --wait --wait-timeout 240
ok "all services are healthy"
dc run --rm demo-data >/dev/null
for _ in $(seq 20); do dc cp proxy:/data/caddy/pki/authorities/local/root.crt /tmp/medicore-ca.crt >/dev/null 2>&1 && break; sleep 1; done
get() { curl -s --cacert /tmp/medicore-ca.crt --retry 5 --retry-connrefused "$@"; }
login() { get -XPOST "$site/api/v1/auth/login" -H 'content-type: application/json' -d "{\"email\":\"patient1@blr.example.test\",\"password\":\"$DEMO_PASSWORD\"}" "$@"; }

echo "One door, with HTTPS"
[ "$(get -o /dev/null -w '%{http_code}' $site/login)" = 200 ] || bad "the page does not answer"
ok "the page answers over HTTPS with a checked certificate"
[ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/login)" = 308 ] || bad "HTTP is not redirected"
ok "HTTP is redirected to HTTPS"
open=$(docker ps --filter label=com.docker.compose.project=medicore-prod --format '{{.Label "com.docker.compose.service"}} {{.Ports}}' | grep -- '->' | cut -d' ' -f1 | sort -u)
[ "$open" = proxy ] || bad "open ports: $open"
ok "only the proxy has open ports; the database cannot be reached"
login -i | grep -i '^set-cookie' | grep -i httponly | grep -qi secure || bad "the cookie is not protected"
ok "the login works, and its cookie is Secure and HttpOnly"
for path in /api/v1/docs /ready /health; do [ "$(get -o /dev/null -w '%{http_code}' $site$path)" = 404 ] || bad "$path is open"; done
ok "documentation and health pages are closed"

echo "Containers without rights"
for s in api worker web ai analytics; do if dc exec -T $s sh -c 'touch /app/x || touch /srv/x' 2>/dev/null; then bad "$s can write files"; fi; [ "$(dc exec -T $s id -u)" != 0 ] || bad "$s runs as root"; done
ok "no program can change its own files or runs as root"
if dc exec -T ai python -c "import urllib.request as u; u.urlopen('https://example.com', timeout=4)" 2>/dev/null; then bad "the AI service reaches the internet"; fi
ok "the AI service cannot reach the internet"
for s in api postgres; do if docker inspect "$(dc ps -q $s)" | grep -qF "$(cat secrets/owner_db_password)"; then bad "a secret is visible in $s"; fi; done
ok "no database password in the settings of a container"

echo "Backup and restore"
dc exec -T backup bash /deploy/backup.sh once
dc exec -T backup bash /deploy/backup.sh check
sql() { dc exec -T postgres psql -U medicore_owner -d medicore -qXAt -c "$1"; }
before=$(sql 'SELECT count(*) FROM consents'); sql 'DELETE FROM consents'
[ "$(sql 'SELECT count(*) FROM consents')" = 0 ] || bad "the accident did not happen"
dc stop api worker >/dev/null 2>&1
if dc run --rm restore >/dev/null 2>&1; then bad "restored without a confirmation"; fi
CONFIRM=replace-all-data dc run --rm restore
dc up -d --no-build --wait --wait-timeout 240 >/dev/null 2>&1
[ "$(sql 'SELECT count(*) FROM consents')" = "$before" ] || bad "the data is not back"
login | grep -q accessToken || bad "no login after the restore"
ok "all $before consents are back, and the login works"
echo; echo "Production check finished: everything behaved as expected."
