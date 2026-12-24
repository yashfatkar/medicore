# MediCore

Hospital, appointment and patient care platform. **Synthetic data only.**

## Status

| Part | Assessments | State |
|---|---|---|
| 1. Repo, Docker, database | 03, 09, 10 | Core work done (see limits below) |
| 2. Login, roles, consent, main APIs | 02, 04 | Next |
| 3-9 | the rest | Not started |

## Run it

You need Docker Desktop and Git.

1. Copy the settings file, then change both passwords in `.env`:
   - Windows PowerShell: `Copy-Item .env.example .env`
   - Mac/Linux: `cp .env.example .env`
2. Start everything: `docker compose up -d --build --wait`
3. Add demo data: `docker compose run --rm seed`
4. Open http://localhost:4000/ready. You should see `"status":"ready"`.

| Task | Command |
|---|---|
| API and database tests | `docker compose run --rm --build api-test` |
| Analytics tests | `docker compose run --rm --build analytics-test` |
| Look inside the database | `docker compose exec postgres psql -U medicore_owner medicore` |
| Logs | `docker compose logs -f api` |
| Stop, keep data | `docker compose down` |
| Stop and **erase all data** | `docker compose down -v` |

Database passwords are fixed when the database is first created. If you change
`OWNER_DB_PASSWORD` later, erase the data and start again.

## Known limits

- No login or business endpoints yet; users are seeded without passwords.
- The web interface and background worker containers do not exist yet.
- The AI extensions of assessments 03, 09 and 10 come in Part 7.
- The database does not check that `provider_id` belongs to a *doctor*; the API will (Part 2).

## Documents

- [Architecture](docs/architecture.md)
- [Database (Assessment 03)](docs/database.md)
- [Docker (Assessment 09)](docs/docker.md)
- [Git workflow (Assessment 10)](docs/git-workflow.md)
