#!/usr/bin/env bash
# Proves that a database of an older version can be upgraded.
#   scripts/check-migrations.sh <older commit or branch>
# Needs OWNER_DATABASE_URL (an empty database), APP_DB_PASSWORD, DEMO_PASSWORD, and installed packages in apps/api.
set -euo pipefail
cd "$(dirname "$0")/.."
base=$(git merge-base "${1:?older version}" HEAD)
folder=apps/api/migrations

echo "1. Old migrations were not changed"
changed=$(git diff --name-status --no-renames "$base" HEAD -- $folder | grep -v '^A' || true)
if [ -n "$changed" ]; then echo "These files were already released. Add a new migration instead:"; echo "$changed"; exit 1; fi

if ! git cat-file -e "$base:$folder" 2>/dev/null; then
  echo "The older version has no database yet. Only a new installation is checked."
  (cd apps/api && npm run -s migrate && npm run -s seed); exit 0
fi

old=$(mktemp -d); trap 'git worktree remove --force "$old" >/dev/null 2>&1 || true' EXIT
git worktree add --quiet --detach "$old" "$base"
echo "2. Install version ${base:0:7} with demo data"
(cd "$old/apps/api" && npm ci --silent && npm run -s migrate && npm run -s seed)
count() { (cd apps/api && node -e '
  const { default: pg } = await import("pg"); const db = new pg.Client({ connectionString: process.env.OWNER_DATABASE_URL }); await db.connect();
  const names = ["patients", "appointments", "encounters", "prescriptions", "lab_results", "invoices", "consents"];
  const out = []; for (const n of names) out.push(`${n}=${(await db.query(`SELECT count(*) AS n FROM ${n}`)).rows[0].n}`);
  console.log(out.join(" ")); await db.end();' --input-type=module); }
before=$(count)
echo "3. Upgrade to this version"
(cd apps/api && npm run -s migrate)
after=$(count)
echo "   before: $before"; echo "   after:  $after"
[ "$before" = "$after" ] || { echo "The upgrade lost or added records"; exit 1; }
echo "4. A second run changes nothing"
(cd apps/api && npm run -s migrate) | grep -q "already up to date"
echo "The upgrade works"
