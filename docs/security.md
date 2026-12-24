# Security (Assessment 04)

Every protected request passes these steps, in this order:

```mermaid
flowchart LR
  A[Token valid?] --> B[Session still open?] --> C[Role allowed?] --> D[Input valid?]
  D --> E[Related to this patient?] --> F[Consent active?] --> G[Do the work and write the audit entry together]
```

## Who may see what

Defined once, in `apps/api/src/access.ts`.

| Area | Patient | Reception | Doctor / nurse | Lab | Billing |
|---|---|---|---|---|---|
| Profile | own | all | in care | - | all |
| Appointments | own | all | in care | - | - |
| Visits, prescriptions | own | - | in care + consent | - | - |
| Lab work | own | - | in care + consent | consent | - |
| Billing | own | - | - | - | all |
| Consent | own | all | - | - | - |

- **In care:** the doctor has an appointment (not cancelled) or a visit with the patient.
  For a nurse, any doctor of the same department does.
- **Administrators** manage staff and read the audit log. They cannot open patient records.
- "All" always means all patients **of the same hospital**.

## Decisions

- **Hidden records answer 404, not 403,** so nobody can test which ids exist. The audit
  log keeps the true reason.
- **The session is checked in the database on every request.** This costs one query, but
  logout, deactivation and role changes work immediately instead of after 15 minutes.
- **Refresh tokens work once.** Reusing one ends the session, because it may be stolen.
  They sit in an HttpOnly, SameSite=Strict cookie and only their hash is stored.
- **Passwords** use scrypt with a random salt. Unknown emails take the same time as known ones.
- **Audit and change share one transaction.** If the audit entry fails, the change is undone.
  Refusals are written separately, because their transaction is cancelled.
- **Login attempts** are limited to 10 per email and address in 15 minutes.

## Limits

- "In care" has no end date: a past visit keeps giving access while consent is active.
- Requests with a missing or invalid token appear in the server log, not in the audit log.
- Behind a reverse proxy, the login limit needs Express `trust proxy` (Part 9).
