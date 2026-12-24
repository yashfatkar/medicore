# Architecture

```mermaid
flowchart LR
  U[Browser] --> W[Next.js web - Part 4]
  W --> A[Express API]
  A --> P[(PostgreSQL)]
  A --> R[(Redis)]
  A --> F[FastAPI analytics]
  R --> K[Worker - later part]
  K --> P
```

| Service | Owns |
|---|---|
| Express API | All business data and every access decision |
| FastAPI analytics | Nothing. It calculates reports from data given to it |
| PostgreSQL | System of record |
| Redis | Temporary cache and job queues. Losing it must not lose business data |

## Decisions

- **Plain SQL migrations with `pg`, no ORM.** The key rules here (exclusion
  constraints, composite foreign keys, grants) are PostgreSQL features that an ORM
  would hide or not support. The cost is writing more SQL by hand.
- **Two database logins.** `medicore_owner` changes tables; `medicore_app` serves
  requests and cannot. A bug in the API therefore cannot drop a table or edit the audit log.
- **`hospital_id` on business tables from day one.** The handbook requires tenant
  isolation for AI features, and adding it later means rewriting every table.
