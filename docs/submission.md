# Submission and live review

## Where is what?

| Assessment | Read | Show |
|---|---|---|
| 01 Screens | [Frontend](frontend.md) | Log in as each role; use a phone width |
| 02 API | [API](api.md) | `demo` |
| 03 Database | [Database](database.md) | ER diagram, `database.test.ts` |
| 04 Login, roles, consent | [Security](security.md) | Withdraw a consent; the doctor is refused |
| 05 File processing | [Data processing](data-processing.md) | **Check a file** as `lab.sara` |
| 06 Reports | [Analytics](analytics.md) | **Reports** as `admin.leela` |
| 07 Workflow | [Workflow](workflow.md) | Cancel a time; the waiting list gets it |
| 08 FHIR and messages | [Interoperability](interoperability.md) | Sandbox at `localhost:4010`, "Broken" |
| 09 Docker | [Docker](docker.md) | `docker compose up` |
| 10 Git | [Git workflow](git-workflow.md) | Issues, branches, pull requests |
| 11 Pipeline | [Pipeline](ci-cd.md) | The red and the green run |
| 12 Tests | [Testing](testing.md) | `access.test.ts` |
| 13 API documentation | [API](api.md) | `localhost:4000/api/v1/docs` |
| 14 Deployment | [Deployment](deployment.md) | `https://localhost:8443`, backup and restore |
| 15 Incidents | [Operations](operations.md), [Report](incident-report.md) | `incident-drill` |
| AI extensions | [AI](ai.md), [Agent](agent.md), [AI security](ai-security.md) | `ai-eval`, `agent-eval`, `agent-demo` |

## One request from the browser to the database: booking

1. `apps/web/src/components/booking.tsx`: the person chooses a time. The page sends it with a new `Idempotency-Key`.
2. Next.js passes `/api/v1` on to the API. In production, Caddy is in front with HTTPS.
3. `apps/api/src/http.ts`: checks the login, the role and every value, and starts a transaction.
4. `apps/api/src/modules/appointments.ts`: may this person book for this patient? Does the doctor work then?
5. PostgreSQL: `appointments_no_provider_overlap` refuses a second booking for the same time, even at the same moment.
6. In the same transaction: the audit entry, the message to the patient, and the saved answer for a repeated request.
7. The worker sends the message later.

## Real, simulated, missing

| Real | Simulated | Missing |
|---|---|---|
| Login, roles, consent, audit, booking rules, reports, FHIR format, agent with approval, MCP, HTTPS setup, backup and restore | Other hospital, email and SMS, payments, all people | Public server, change of the own password, second login factor, review by lawyers and doctors |
| Search and safety rules of the AI | The model in test mode copies sentences and follows simple rules | Test with a real model (`ai-live.yml` can do it) |

## Questions you should be able to answer

- Why can two people never book the same time? *The database decides, not the page and not only the API.*
- Why 404 and not 403 for a patient of somebody else? *403 would tell that this patient exists.*
- What happens when the database stops during a booking? *Nothing is saved; the same key makes a repeat safe.*
- What can the AI do by itself? *Nothing. It chooses a step; the API checks it, and a person approves a change.*
- Why does the evaluation show 100%? *Test mode and questions written by the same team. It proves the system, not a model.*
- What would you do next? *Real server, password change, second factor, evaluation with a real model.*

## If a small change is asked for

| Wish | Where |
|---|---|
| A new field of a patient | New migration, `modules/people.ts`, `docs/shapes.ts`, `npm run docs`, the page, a test |
| Another limit for an alert | `ops/watch.ts` and `ops.test.ts` |
| A role may see one more thing | `roles` of the route, `npm run docs`; `access.test.ts` tests it by itself |
| A new rule for the assistant | New prompt version, `registry.json`, `ai-eval` |

## Before you hand it in

- [ ] All pull requests are merged into `main`, and the pipeline is green
- [ ] `.env` and `secrets/` are not on GitHub
- [ ] Contacts in [Operations](operations.md) are filled in
- [ ] Screenshots and evidence files are saved (GitHub deletes them after 30 days)
- [ ] A short recording: booking, consent, assistant, agent with approval, incident exercise
- [ ] You can explain every part, also what was made with the help of an AI
