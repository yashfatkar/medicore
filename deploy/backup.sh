#!/usr/bin/env bash
# Encrypted backups of the database.
#   loop     a backup every day, and every 7 days a restore check (this is how the "backup" service runs)
#   once     one backup now
#   check    restores the newest backup into a separate database, looks at it, and removes it
#   restore  replaces the database. Needs CONFIRM=replace-all-data and the owner login. The old one is kept under another name
set -euo pipefail
folder=${BACKUP_FOLDER:-/backups} key=${BACKUP_KEY_FILE:-/run/secrets/backup_key} keep=${BACKUP_KEEP:-14}
export PGHOST=${PGHOST:-postgres} PGUSER=${PGUSER:-medicore_backup} PGDATABASE=${PGDATABASE:-medicore}
[ -z "${PGPASSWORD_FILE:-}" ] || { PGPASSWORD=$(cat "$PGPASSWORD_FILE"); export PGPASSWORD; }
umask 077

log() { echo "$(date -u +%FT%TZ) $*"; }
note() { psql -qXc "INSERT INTO backups (kind, ok, bytes, seconds, note) VALUES ('$1', $2, ${3:-NULL}, $4, $5)"; }
open_backup() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" -in "$1"; }
newest() { find "$folder" -maxdepth 1 -name 'medicore-*.dump.enc' | sort | tail -1; }

make_backup() {
  local start=$SECONDS name file part
  name=medicore-$(date -u +%Y%m%dT%H%M%SZ).dump.enc; file=$folder/$name; part=$folder/.$name.part
  rm -f "$folder"/.*.part
  pg_dump --format=custom | openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 -pass "file:$key" -out "$part"
  open_backup "$part" | pg_restore -f /dev/null                 # reads all of it: the key fits, and nothing is missing
  (cd "$folder" && mv "$part" "$name" && sha256sum "$name" > "$name.sha256")
  note backup true "$(stat -c %s "$file")" $((SECONDS - start)) "'$name'"
  find "$folder" -maxdepth 1 -name 'medicore-*.dump.enc' | sort | head -n "-$keep" | while read -r old; do rm -f "$old" "$old.sha256"; done
  log "Backup done: $name, $(stat -c %s "$file") bytes, $((SECONDS - start)) s"
}

verify() { # the file is the one that was written
  local file=$1
  [ -f "$file" ] || { log "There is no backup"; return 1; }
  (cd "$(dirname "$file")" && sha256sum --check --quiet "$(basename "$file").sha256")
}

check_backup() {
  local start=$SECONDS file try=medicore_restore_check
  file=$(newest); verify "$file"
  psql -qX -d postgres -c "DROP DATABASE IF EXISTS $try" -c "CREATE DATABASE $try"
  open_backup "$file" | pg_restore --exit-on-error --no-owner --no-privileges -d "$try"
  local count="SELECT format('patients=%s appointments=%s lab_results=%s audit_logs=%s migrations=%s', (SELECT count(*) FROM patients), (SELECT count(*) FROM appointments), (SELECT count(*) FROM lab_results), (SELECT count(*) FROM audit_logs), (SELECT count(*) FROM schema_migrations))"
  local now before_now
  now=$(psql -qXAt -c "$count"); before_now=$(psql -qXAt -d "$try" -c "$count")
  log "In the backup: $before_now"; log "Now:           $now"
  # The rules of the tables must be there too, not only the rows.
  [ "$(psql -qXAt -d "$try" -c "SELECT count(*) FROM pg_constraint WHERE conname = 'appointments_no_patient_overlap'")" = 1 ]
  [ "$(psql -qXAt -d "$try" -c "SELECT count(*) FROM pg_trigger WHERE tgname = 'audit_logs_no_change'")" = 1 ]
  case "$before_now" in *"migrations=0"*) return 1;; esac
  psql -qX -d postgres -c "DROP DATABASE $try"
  note restore_check true NULL $((SECONDS - start)) "'$(basename "$file")'"
  log "Restore check done in $((SECONDS - start)) s"
}

restore() {
  [ "${CONFIRM:-}" = replace-all-data ] || { log "This replaces all data. Stop api and worker first, then set CONFIRM=replace-all-data"; return 1; }
  local file=${FILE:+$folder/$FILE} old
  file=${file:-$(newest)}; verify "$file"
  open_backup "$file" | pg_restore -f /dev/null
  old=${PGDATABASE}_before_$(date -u +%Y%m%d%H%M%S)
  psql -qX -v ON_ERROR_STOP=1 -d postgres \
    -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicore_app') THEN CREATE ROLE medicore_app; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicore_backup') THEN CREATE ROLE medicore_backup; END IF; END \$\$" \
    -c "SELECT count(pg_terminate_backend(pid)) AS closed FROM pg_stat_activity WHERE datname = '$PGDATABASE' AND pid <> pg_backend_pid()" \
    -c "ALTER DATABASE $PGDATABASE RENAME TO $old" -c "CREATE DATABASE $PGDATABASE"
  if ! open_backup "$file" | pg_restore --exit-on-error -d "$PGDATABASE"; then
    psql -qX -v ON_ERROR_STOP=1 -d postgres -c "DROP DATABASE $PGDATABASE WITH (FORCE)" -c "ALTER DATABASE $old RENAME TO $PGDATABASE"
    log "The restore failed. The old database is back, unchanged"; return 1
  fi
  log "Restored $(basename "$file"). The old data is kept in the database $old. Now run migrate, then start api and worker"
}

case "${1:-loop}" in
  # Never two at the same time.
  once) exec 9> "$folder/.lock"; flock 9; make_backup ;;
  check) exec 9> "$folder/.lock"; flock 9; check_backup ;;
  restore) restore ;;
  loop)
    day=0
    while true; do
      # "bash $0" runs in its own process, so a failure stops that run and not the loop.
      if ! bash "$0" once; then log "BACKUP FAILED"; note backup false NULL 0 "'see the logs'" || true
      elif [ $((day % 7)) -eq 0 ] && ! bash "$0" check; then log "RESTORE CHECK FAILED"; note restore_check false NULL 0 "'see the logs'" || true; fi
      day=$((day + 1)); sleep "${BACKUP_SECONDS:-86400}" & wait $!
    done ;;
  *) echo "Use: loop, once, check or restore"; exit 2 ;;
esac
