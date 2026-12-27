# Secure deployment (Assessment 14)

`compose.prod.yaml` is the production setup. It uses the same images as the training system, but has its own data, its own
secrets, and other rules.

```mermaid
flowchart LR
  P[Person] -- HTTPS --> C[Caddy: the only open door]
  C --> W[Web]
  W --> A[API]
  subgraph data [Network "data": no internet]
    D[(PostgreSQL)]
    R[(Redis)]
    B[Backup job]
  end
  subgraph services [Network "services": no internet]
    I[AI service]
    N[Reports]
  end
  A --> D & R & I & N
  K[Worker] --> D & I
  B --> D
  B --> E[(Encrypted backups)]
```

| | Training (`compose.yaml`) | Production (`compose.prod.yaml`) |
|---|---|---|
| Address | `http://localhost:3000`, only this computer | HTTPS, one door |
| Secrets | `.env` | Files in `secrets/`, not visible in `docker inspect` |
| Demo accounts, sandbox, API page, early check-in | yes | **no** |
| Containers | normal | read-only, no rights, memory limits, not root |
| Backups | none | daily, encrypted, with a restore check every 7 days |
| Broken prompt for exercises | yes | no |

## Try it on your computer (Windows, PowerShell)

It can run beside the training system. First build the images once with `docker compose build api web ai analytics`.

```powershell
docker run --rm -v "${PWD}:/work" -w /work node:22-slim node scripts/new-secrets.mjs
docker compose -f compose.prod.yaml up -d --no-build --wait
docker compose -f compose.prod.yaml run --rm demo-data
```

Open **https://localhost:8443**. The browser warns, because the certificate comes from the test authority of Caddy and not from a public
one. For this address on your own computer you can go on. The demo password is the `DEMO_PASSWORD` of your `.env`.

Stop: `docker compose -f compose.prod.yaml down`. With `--volumes` the data and **the backups** are deleted too.

## On a server

You need a Linux server with Docker, a domain that points to it, and open ports 80 and 443 (and SSH only for you).

1. Get the code of the released version, and the images: `docker login ghcr.io`, then in `.env`:

   ```
   API_IMAGE=ghcr.io/OWNER/medicore/api:1.0.0
   WEB_IMAGE=ghcr.io/OWNER/medicore/web:1.0.0
   AI_IMAGE=ghcr.io/OWNER/medicore/ai:1.0.0
   ANALYTICS_IMAGE=ghcr.io/OWNER/medicore/analytics:1.0.0
   PROD_SITE=medicore.example.org
   PROD_BIND=0.0.0.0
   PROD_HTTP_PORT=80
   PROD_HTTPS_PORT=443
   ```
2. Create the secrets with the first command above. **Store a copy of `secrets/backup_key` in another safe place.**
3. `docker compose -f compose.prod.yaml up -d --wait`. Caddy gets a real certificate by itself.
4. Create the first hospital. The password is shown once:

   ```bash
   HOSPITAL_CODE=BLR HOSPITAL_NAME="My Hospital" ADMIN_EMAIL=admin@example.org ADMIN_NAME="Admin Name" \
     docker compose -f compose.prod.yaml run --rm create-hospital
   ```
5. When HTTPS works, set `PROD_HSTS_SECONDS=31536000` and start again.
6. Copy the backups to another place every day. A backup on the same machine does not help when the machine is lost.
7. Fill in the contacts in [Operations](operations.md).

## Who has which login

| Login | Used by | May |
|---|---|---|
| `medicore_owner` | `migrate`, `restore`, `create-hospital` (each runs and stops) | everything |
| `medicore_app` | API, worker | read and write rows; **not** change tables or the audit log |
| `medicore_backup` | backup job | read; create a database of its own for the restore check |

## Update and go back

- **Update:** set the new version in `.env`, make a backup (`exec backup bash /deploy/backup.sh once`), then `up -d --wait`.
- **Go back:** set the old version, then `up -d --wait`. This works while the older version understands the newer tables. Migrations so far only add things.
- **Prompt or model:** under Assistant settings, or `PROD_AI_...` in `.env`. No new release is needed.

## Backup and restore

```powershell
docker compose -f compose.prod.yaml exec backup bash /deploy/backup.sh once
docker compose -f compose.prod.yaml exec backup bash /deploy/backup.sh check
```

The check restores the newest backup into a separate database, compares the numbers, looks for the important rules, and removes it again.

**Real restore** (replaces all data; the old database is kept under another name):

```powershell
docker compose -f compose.prod.yaml stop api worker
$env:CONFIRM='replace-all-data'
docker compose -f compose.prod.yaml run --rm restore
Remove-Item Env:CONFIRM
docker compose -f compose.prod.yaml up -d --wait
```

For an older file, also set `$env:FILE` to its name.

- **You can lose up to 24 hours** of data, because there is one backup a day. A real hospital needs continuous copies (WAL archiving).
- **After a restore, check consents and closed accounts.** A consent that was withdrawn after the backup is valid again. The kept old database shows which.

## Audit log

Nobody can change or delete it: the application login has no right to, and a trigger stops the owner by mistake. It is part of every backup. There is no
automatic deletion, because how long it must be kept is a legal question.

## What was tested

`scripts/check-production.sh` runs in the pipeline. It starts this setup and proves: HTTPS with a checked certificate, only one open door, a protected cookie, closed
documentation, no writing and no root inside the containers, no internet for the AI service, no visible password, backup, restore check, and a
real restore after an accident.

## Limits

- **There is no public address yet.** It was tried on a computer and in the pipeline, not on a rented server with a domain.
- One machine: when it stops, MediCore stops.
- Logs stay on the machine (100 MB for each service). A real system needs a central place for logs.
- A user cannot change the own password yet.
- It is not checked for the law on health data. Use invented data only.
