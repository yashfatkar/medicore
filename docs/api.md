# API (Assessments 02 and 13)

Base address: `http://localhost:4000/api/v1`. 

**Full documentation with examples and all error codes: <http://localhost:4000/api/v1/docs>** (while MediCore runs)

| File in `docs/generated` | Use |
|---|---|
| `openapi.json` | OpenAPI 3.1, for every tool that reads it |
| `medicore.postman_collection.json` | Import in Postman, set the variable `password`, run Login > Log in |
| `agent-tools.json` | JSON schemas, roles, time limits and errors of the agent and MCP tools |

These files are **made from the code** and never written by hand: `npm run docs` in `apps/api`. The rules that check a request also write
its documentation. Tests compare every answer with it, and an undocumented field or error makes a test fail.

This page is the short overview.

## Rules for every request

- Send `Authorization: Bearer <accessToken>`, except for login and refresh.
- Success: `{ "data": ... }`. Lists add `"page": { "page", "pageSize", "hasMore" }`
  and accept `?page=1&pageSize=20` (maximum 100).
- Error: `{ "error": { "code", "message", "details", "requestId" } }`.
- Endpoints marked **K** need an `Idempotency-Key` header. Repeating the same request
  with the same key returns the first answer and does nothing twice.
- A lab result needs `labelMrn`, the patient number typed from the sample.
- Money is in paise. Dates with a time need an offset, such as `2027-01-04T10:00:00+05:30`.

| Status | Meaning |
|---|---|
| 400 | A value is missing or invalid |
| 401 | Not logged in |
| 403 | The role or consent does not allow it |
| 404 | Does not exist, or you may not know that it exists |
| 409 | Conflicts with the current state, such as a taken slot |
| 422 | Understood, but breaks a business rule |
| 429 | Too many login attempts or questions |
| 503 | Reports, sharing or the other hospital are off, busy or not reachable; everything else keeps working |

## Endpoints

| Method and path | Who |
|---|---|
| POST `/auth/login`, POST `/auth/refresh` | everyone |
| GET `/auth/me`, POST `/auth/logout` | logged in |
| POST `/patients`, PATCH `/patients/:id` | receptionist |
| GET `/patients`, GET `/patients/:id` | receptionist, billing, treating doctor/nurse; a patient only by own id |
| GET/PUT/DELETE `/patients/:id/consents[/:scope]` | the patient, receptionist |
| GET `/departments`, `/providers`, `/providers/:id/schedule` | logged in |
| POST `/departments`, GET/POST `/staff`, PATCH `/staff/:id`, PUT `/providers/:id/schedule` | administrator |
| POST `/appointments` **K** | receptionist, the patient |
| GET `/appointments`, `/appointments/:id` | receptionist, the patient, treating doctor/nurse |
| POST `/appointments/:id/status` | receptionist; nurse (check in); patient (cancel) |
| POST `/appointments/:id/reschedule` | receptionist, the patient |
| GET `/providers/:id/availability?from=2027-01-04&days=7` | logged in |
| GET `/providers/:id/time-off` | administrator, receptionist (without the reason) |
| POST `/providers/:id/time-off`, DELETE `/time-off/:id` | administrator |
| GET/POST `/waitlist`, DELETE `/waitlist/:id` | the patient, receptionist |
| POST `/waitlist/:id/accept`, `/waitlist/:id/decline` | the patient, receptionist |
| POST `/encounters`, PATCH `/encounters/:id`, POST `/encounters/:id/complete`, `/encounters/:id/cancel` | the doctor of the visit |
| POST `/encounters/:id/diagnoses`, `/prescriptions`, `/lab-orders` | the doctor of the visit |
| GET `/encounters/:id`, `/patients/:id/encounters`, `/patients/:id/prescriptions` | the patient, treating doctor/nurse |
| POST `/prescriptions/:id/cancel`, `/prescriptions/:id/complete` | the prescribing doctor |
| POST `/lab-orders/:id/cancel` | the ordering doctor |
| GET `/lab-orders`, POST `/lab-orders/:id/collect`, `/lab-orders/:id/results` | lab technician |
| GET `/patients/:id/lab-orders` | the patient, treating doctor/nurse, lab technician |
| POST `/invoices` **K**, `/invoices/:id/issue`, `/invoices/:id/payments` **K** | billing officer |
| GET `/invoices/:id`, `/patients/:id/invoices` | billing officer; the patient, except drafts |
| GET `/reports/utilization`, `/wait-times`, `/lab-turnaround`, `/population` with `?from=2026-12-01&to=2026-12-25` | administrator |
| POST `/reports/file-check/labs` or `/appointments`, CSV up to 2 MB as `text/csv` | administrator, lab technician |
| POST `/patients/:id/exchanges` **K** | treating doctor, with consent to share |
| GET `/patients/:id/exchanges` | the patient, treating doctor/nurse |
| GET `/patients/:id/outside-results` | treating doctor/nurse, with consent to share |
| GET `/messages`, POST `/messages/:id/retry` | administrator |
| POST `/webhooks/messages` | the message provider, with a valid signature |
| POST `/assistant/questions` (answer in steps, see [AI](ai.md)) | logged in |
| PUT `/assistant/runs/:id/feedback` | the person who asked |
| POST `/patients/:id/overview` (answer in steps) | treating doctor/nurse, with consent for AI |
| GET/POST `/documents`, GET/PUT `/documents/:id`, POST `/documents/:id/withdraw` | administrator |
| POST `/agent/runs`, POST `/agent/runs/:id/continue` (answer in steps, see [Agent](agent.md)) | patient (own), receptionist |
| GET `/agent/runs/latest`, GET `/agent/runs/:id` | the person who asked |
| POST `/agent/runs/:id/approve`, `/undo`, `/cancel` | the person who asked |
| POST `/mcp` (MCP) | logged in, tools by role |
| GET `/ai/status`, PATCH `/ai/settings` | administrator |
| GET `/audit-logs` | administrator |
