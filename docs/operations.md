# Operations and runbook (Assessments 14 and 15)

**Where to look first:** log in as administrator, open **System status**.

## Contacts

Fill this in before you go live. Use roles and shared addresses, not private numbers, because this file is in the repository.

| Role | Who | How | When |
|---|---|---|---|
| First on call | @yashfatkar (project owner) | GitHub issue in this repository | every alert |
| Technical lead | @yashfatkar (project owner) | GitHub issue in this repository | after 30 minutes without a solution |
| Medical lead | Simulated: head doctor of the hospital | Simulated: hospital front desk | when care of patients is affected |
| Data protection | Simulated: data protection officer | Simulated: private message, never a public issue | **at once**, when somebody may have seen records without permission |

This is a training project with invented patients. A real hospital must name real people and a second person on call.

## How serious is it?

| Level | Meaning | First step within |
|---|---|---|
| 1 | Records seen by the wrong person, wrong data at a patient, or nothing works | 15 minutes |
| 2 | An important part does not work, but there is another way | 1 hour |
| 3 | Something is slow or late | next working day |

## Alerts

The worker compares the numbers with these limits every 10 seconds. It opens an alert once, and closes it when all is well.
With `PROD_ALERT_WEBHOOK_URL` it also sends the alert to a chat, without any person in it.

| Alert | Limit | First step |
|---|---|---|
| `api_errors` | 5% of requests fail (at least 5) in 10 minutes | Logs of `api`. New version? Go back |
| `denied_access` | 20 refused attempts of one person in 10 minutes | Audit log; switch the account off under Staff |
| `messages_late`, `exchange_late` | waiting for 10 minutes | Is the partner reachable? Nothing is lost |
| `ai_fallback` | 30% without a written answer | Is `ai` or the model running? |
| `ai_finds_nothing` | 60% found nothing | Documents withdrawn or expired? |
| `ai_slow` | 60 s for the slowest tenth | Load of the model |
| `ai_cost` | 80% of the daily tokens | Unusual use? At 100% it stops until tomorrow |
| `agent_tools_fail` | half of the steps fail | Prompt or model changed? |
| `agent_runaway` | 3 runs in circles in 15 minutes | **The system switches the helper off by itself.** Go back to the older prompt |
| `backup_old` | no good backup for 26 hours | Logs of `backup` |
| `data_problem` | any record that does not fit | Stop changes, see "Check the data" |

The limits are in `apps/api/src/ops/watch.ts`.

## Find out what happened

Every answer has a request id (`x-request-id`; error messages show it). The same id is in the logs of `api` and `ai`, in `audit_logs.request_id`, and in `ai_runs.request_id`.

```powershell
docker compose logs api ai worker | Select-String "THE-REQUEST-ID"
docker compose exec postgres psql -U medicore_owner -d medicore -c "SELECT created_at, action, outcome, reason FROM audit_logs WHERE request_id = 'THE-REQUEST-ID'"
```

For production, add `-f compose.prod.yaml` after `docker compose`.

## Stop something

| What | How |
|---|---|
| One account | **Staff > Switch off**. All sessions end at once |
| The appointment helper | **Assistant settings > Switch helper off**. Approvals and MCP stop too |
| All AI | **Assistant settings > Switch off** |
| Messages and exchange | `docker compose stop worker`. Everything waits in the database |
| Everything | `docker compose stop proxy` in production |

## Check the data

`incident-drill` prints "Data check" after each incident. It asks for overlapping appointments, results or prescriptions of the wrong
patient, invoices that are paid too much, and actions of the agent without approval. All answers must be 0. The worker asks the same every hour.

## The exercise

```powershell
docker compose run --rm incident-drill
docker compose run --rm incident-drill node dist/ops/drill.js agent
```

Names: `access`, `conflict`, `messages`, `database`, `lab`, `agent`. **Only on the training system.** It switches an account and the helper off and on again,
stops the database for a moment, and refuses to run in production.

## After an incident

1. Write the report within 2 days. Use [the example](incident-report.md). Look for causes, not for guilty people.
2. Add a test that would have found it.
3. Change this page if something was missing.
