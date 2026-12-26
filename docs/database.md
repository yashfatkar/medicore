# Database (Assessment 03)

```mermaid
erDiagram
  HOSPITALS ||--o{ USERS : has
  HOSPITALS ||--o{ DEPARTMENTS : has
  USERS ||--o{ USER_ROLES : holds
  USERS ||--o{ SESSIONS : opens
  SESSIONS ||--o{ REFRESH_TOKENS : uses
  HOSPITALS ||--o{ HOSPITAL_COUNTERS : numbers
  USERS ||--o| STAFF : "may be"
  USERS ||--o| PATIENTS : "may be"
  DEPARTMENTS |o--o{ STAFF : groups
  STAFF ||--o{ PROVIDER_SCHEDULES : works
  STAFF ||--o{ PROVIDER_TIME_OFF : takes
  STAFF ||--o{ APPOINTMENTS : attends
  PATIENTS ||--o{ APPOINTMENTS : books
  APPOINTMENTS |o--o| ENCOUNTERS : becomes
  PATIENTS ||--o{ WAITLIST_ENTRIES : joins
  STAFF ||--o{ WAITLIST_ENTRIES : "is waited for"
  WAITLIST_ENTRIES |o--o{ APPOINTMENTS : "is offered"
  PATIENTS ||--o{ ENCOUNTERS : has
  ENCOUNTERS ||--o{ DIAGNOSES : records
  ENCOUNTERS ||--o{ PRESCRIPTIONS : produces
  PRESCRIPTIONS ||--o{ PRESCRIPTION_ITEMS : contains
  ENCOUNTERS ||--o{ LAB_ORDERS : requests
  LAB_ORDERS ||--o{ LAB_RESULTS : receives
  PATIENTS ||--o{ INVOICES : owes
  INVOICES ||--o{ INVOICE_LINES : lists
  INVOICES ||--o{ PAYMENTS : "paid by"
  APPOINTMENTS ||--o{ MESSAGES : "is announced by"
  PATIENTS ||--o{ RECORD_EXCHANGES : "is shared in"
  HOSPITALS ||--o{ KNOWLEDGE_DOCUMENTS : approves
  KNOWLEDGE_DOCUMENTS ||--o{ KNOWLEDGE_CHUNKS : "is cut into"
  KNOWLEDGE_CHUNKS ||--o{ CHUNK_EMBEDDINGS : "has for each model"
  HOSPITALS ||--o{ ALERTS : "has problems"
  USERS ||--o{ AI_RUNS : starts
  USERS ||--o{ AGENT_RUNS : "asks and approves"
  PATIENTS ||--o{ AGENT_RUNS : "is about"
  AGENT_RUNS ||--o{ AGENT_STEPS : records
  AI_RUNS ||--o| AI_FEEDBACK : receives
  PATIENTS ||--o{ CONSENTS : gives
  PATIENTS |o--o{ AUDIT_LOGS : "is subject of"
```

## Rules the database enforces

| Rule | How |
|---|---|
| A doctor cannot have overlapping appointments | Exclusion constraint on doctor + time range |
| A patient cannot be with two doctors at once | Exclusion constraint on patient + time range |
| Status steps cannot be skipped or reversed | `allowed_transitions` table and a trigger |
| Rows of two hospitals cannot be linked | Foreign keys include `hospital_id` |
| A lab result cannot belong to the wrong patient | Foreign key includes `patient_id` |
| A lab correction never overwrites the original | New row with `corrects_id`; the API login has no UPDATE |
| Audit entries cannot be edited or deleted | Trigger, plus no UPDATE/DELETE permission |
| One active consent per patient and purpose | Partial unique index; old rows are kept |
| A payment reference is recorded once | Unique constraint |

### Why not check for overlaps in code?

Code would read "is the slot free?", then insert. Two requests can both read
"free" before either inserts. The constraint is checked by PostgreSQL during the
insert, so only one can succeed. A test sends 20 bookings at once and expects one winner.

PostgreSQL can report a losing booking as an overlap (`23P01`) or, under heavy
contention, a deadlock (`40P01`). The API retries a deadlock and reports an overlap as 409.

## Reporting columns

`appointments.checked_in_at` is set by a trigger at check-in. Migration 008 filled it for
older rows from the audit log.

## Limits

- `consents_one_active_idx` cannot consider the clock, so an expired consent must be
  revoked before a new one is granted. The API does both in one transaction.
- The audit trigger does not stop a database superuser who disables it.

## Migrations

Files run in name order, each in its own transaction, with a lock so two runs cannot
overlap. Editing an applied file is refused. To undo something, add a new migration.
