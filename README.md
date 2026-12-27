# MediCore

Hospital, appointment and patient care platform. **Synthetic data only.**

## Status

| Part | Assessments | State |
|---|---|---|
| 1. Repo, Docker, database | 03, 09, 10 | Core work done (see limits below) |
| 2. Login, roles, consent, main APIs | 02, 04 | Core work done (see limits below) |
| 3. Booking and care workflow | 07 | Core work done (see limits below) |
| 4. Screens for each role | 01 | Core work done (see limits below) |
| 5. Python processing and analytics | 05, 06 | Core work done (see limits below) |
| 6. FHIR exchange and notifications | 08 | Core work done (see limits below) |
| 7A. AI assistant, documents, overview, evaluation | all | Core work done (see limits below) |
| 7B. Agent with approval, tools (MCP) | 07, 08 | Core work done (see limits below) |
| 8. Pipeline, tests, API documentation | 11, 12, 13 | Core work done (see limits below) |
| 9. Deployment and incidents | 14, 15 | Core work done (see limits below) |

## Run it

You need Docker Desktop and Git.

1. Copy the settings file, then change the passwords and fill in the empty keys in `.env`:
   - Windows PowerShell: `Copy-Item .env.example .env`
   - Mac/Linux: `cp .env.example .env`
2. Start everything: `docker compose up -d --build --wait`
3. Add demo data: `docker compose run --rm seed`
4. Open http://localhost:3000 and log in with a demo account (see below).
   If another program uses port 3000, add `WEB_PORT=3001` to `.env`, start again and use that port.

| Task | Command |
|---|---|
| Walk through a full patient visit | `docker compose run --rm demo` |
| API and database tests | `docker compose run --rm --build api-test` |
| Add 60 days of past visits for the reports | `docker compose run --rm seed-history` |
| Load the sample documents for the assistant | `docker compose run --rm seed-knowledge` |
| Measure the assistant | `docker compose run --rm ai-eval` |
| See the agent and MCP step by step | `docker compose run --rm agent-demo` |
| Incident exercise | `docker compose run --rm incident-drill` |
| Measure the agent | `docker compose run --rm agent-eval` |
| AI service tests | `docker compose run --rm --build ai-test` |
| Read the simulated emails and SMS | open http://localhost:4010 |
| Check the sample files and measure speed | `docker compose run --rm process-samples` |
| Whole system in a real browser (first time: 1 GB download) | `docker compose run --rm --build e2e` |
| Screen tests | `docker compose run --rm --build web-test` |
| Analytics tests | `docker compose run --rm --build analytics-test` |
| Look inside the database | `docker compose exec postgres psql -U medicore_owner medicore` |
| Logs | `docker compose logs -f api` |
| Stop, keep data | `docker compose down` |
| Stop and **erase all data** | `docker compose down -v` |

Database passwords are fixed when the database is first created. If you change
`OWNER_DB_PASSWORD` later, erase the data and start again.

## Demo logins

After seeding, every demo account uses the `DEMO_PASSWORD` from your `.env`.
Replace `blr` with `pun` for the second hospital.

`reception.rohan@blr.example.test`, `dr.asha@...`, `dr.vikram@...`, `nurse.meera@...`,
`lab.sara@...`, `billing.imran@...`, `admin.leela@...`, `patient1@...` to `patient3@...`

Demo accounts are for local use. Never seed a public deployment.

## Known limits

- Messages and record exchange use a local sandbox. No real provider or hospital is connected.
- Changing working hours does not move appointments that are already booked.
- A shift cannot pass midnight; enter it as two days.
- A new patient cannot create a portal login yet; only seeded patients have one.
- There is no password change or reset yet.
- There is no emergency ("break-glass") access. If consent is withdrawn during a visit,
  the doctor cannot continue that visit until consent is given again.
- Reports use today's working hours, also for past weeks, because old hours are not kept.
- The website uses the first role of an account; accounts with two roles are not supported on screen.
- Browser tests (Playwright) join the project in Part 8.
- The assistant starts in test mode, which copies sentences. A real model was not part of the automatic tests.

## Documents

- [Architecture](docs/architecture.md)
- [Screens (Assessment 01)](docs/frontend.md)
- [AI assistant](docs/ai.md) and [its security](docs/ai-security.md)
- [Appointment helper (agent) and MCP](docs/agent.md)
- [FHIR exchange and messages (Assessment 08)](docs/interoperability.md)
- [Data processing (Assessment 05)](docs/data-processing.md)
- [Reports (Assessment 06)](docs/analytics.md)
- [API (Assessments 02 and 13)](docs/api.md), and <http://localhost:4000/api/v1/docs> while it runs
- [Testing (Assessment 12)](docs/testing.md)
- [Secure deployment (Assessment 14)](docs/deployment.md)
- [Operations and runbook](docs/operations.md), [incident reports (Assessment 15)](docs/incident-report.md)
- **[Submission and live review](docs/submission.md)**
- [Pipeline (Assessment 11)](docs/ci-cd.md)
- [Workflow and waiting list (Assessment 07)](docs/workflow.md)
- [Security (Assessment 04)](docs/security.md)
- [Database (Assessment 03)](docs/database.md)
- [Docker (Assessment 09)](docs/docker.md)
- [Git workflow (Assessment 10)](docs/git-workflow.md)
