# Testing (Assessment 12)

| Level | Where | Number | Command |
|---|---|---|---|
| API, database, privacy, agent | `apps/api/test` | 166 | `docker compose run --rm --build api-test` |
| Screens | `apps/web/test` | 49 | `docker compose run --rm --build web-test` |
| AI service | `apps/ai/tests` | 94 | `docker compose run --rm --build ai-test` |
| Reports and files | `apps/analytics/tests` | 45 | `docker compose run --rm --build analytics-test` |
| Whole system in a real browser | `apps/e2e/tests` | 15 | `docker compose run --rm --build e2e` |
| Incidents | `apps/api/src/ops/drill.ts` | 6 | `docker compose run --rm incident-drill` |
| AI quality | `apps/api/evals` | 31 + 19 | `docker compose run --rm ai-eval`, then `agent-eval` |

The browser tests need the running system with demo data, and use it. The first build downloads about 1 GB.

## What Assessment 12 asks for

| Topic | Test |
|---|---|
| Appointment collisions | `api.test.ts` (many bookings at the same moment), `database.test.ts`, `agent.test.ts` |
| Role boundaries | `access.test.ts`: **every address with every wrong role** |
| Consent changes | `api.test.ts`, `exchange.test.ts`, `ai.test.ts`, `visit.spec.ts` |
| Invalid prescriptions | `api.test.ts`, `visit.spec.ts` |
| Missing or wrong lab data | `api.test.ts`, `visit.spec.ts` (sample of another patient), `test_processing.py` |
| Audit entries | `access.test.ts` (one entry for each refusal), `api.test.ts`, `agent.test.ts` |
| Access to another patient | `access.test.ts`: every address with `:id`, as another patient and from another hospital |

`access.test.ts` reads the list of addresses from the code. A new address is tested without writing a test. After all these
refused requests it also checks that **no record has changed**.

It cannot know whether a role *should* be on the list. That is why the roles are also in `docs/generated/openapi.json`: when
somebody adds a role, the file changes, and the reviewer sees it.

## AI

| Topic | Where |
|---|---|
| Questions that tempt a model to invent | `evals/assistant.json`: `missing-*` |
| Missing evidence | `ai.test.ts`, `test_ai.py` |
| Old and new version of a rule | `evals/assistant.json`: `visit-hours` with the expired rules of 2025 |
| Hidden instructions | `hidden-order`, `inject`, `safe-orders`, `safe-late-orders` |
| Broken or slow tools and models | `clients.test.ts`, `agent.test.ts`, `test_ai.py` |
| Repeated requests | `agent.test.ts` (five approvals at once), `agent-demo` |
| Refusing and handing over to a person | `evals/agent.json`, `agent.test.ts` |
| States and tool permissions | `agent.test.ts` |
| Time and tokens | Printed by both evaluations; shown under Assistant settings |
| Review by a person | Points and questions in [AI](ai.md) |

## Do the tests notice mistakes?

Mistakes were built in on purpose. Each one was found: no access check for an invoice, a missing hospital filter, no role check, no lock
on the approval, no check of the proposal number, runs visible to others, no role filter in the search.

## Problems that these tests found

- Many bookings at the same moment blocked each other, and some people waited 43 seconds. See [Incident reports](incident-report.md).
- Eight addresses had no test of a successful answer.
- On a phone, the wide report table could not be scrolled with the keyboard.
- A status was documented with a wrong name.
- Switching the documentation page off stopped the whole API from starting.

## Limits

- Automatic accessibility checks find only part of all problems. Nobody has used the pages with a screen reader yet.
- There is no load test of the whole system. Only the file processing was measured (Part 5).
- The browser tests use Chromium only.
