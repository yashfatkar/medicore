# Architecture

```mermaid
flowchart LR
  U[Browser] --> W[Next.js web]
  W --> A[Express API]
  A --> P[(PostgreSQL)]
  A --> R[(Redis)]
  A --> F[FastAPI analytics]
  K[Worker] --> P
  K --> S[Sandbox: other hospital, email and SMS]
  A --> S
  A --> I[AI service]
  K --> I
  I --> O[Ollama, optional]
  S -- signed delivery report --> A
```

| Service | Owns |
|---|---|
| Next.js web | Nothing. It shows data and passes `/api/v1` on to the API |
| Express API | All business data and every access decision |
| Worker | Nothing. It moves expired waiting-list offers on, sends messages and shares records |
| AI service | Nothing. It writes and checks answers from passages that the API sends |
| Sandbox | Only training data in memory. It plays the outside services |
| FastAPI analytics | Nothing. It calculates reports from data given to it |
| PostgreSQL | System of record |
| Redis | Temporary cache and job queues. Losing it must not lose business data |

## Decisions

- **The agent proposes, a person acts.** Pages, agent and MCP use the same booking functions, so the same rules hold everywhere.

- **Search stays in PostgreSQL, next to the access rules.** The AI service never decides who may see a text.

- **The worker reads due work from PostgreSQL, not from a Redis queue.** An offer and its
  expiry time are saved together, so a restart or a lost queue cannot forget one.
  Locked rows are skipped, so several workers can run safely.
- **Plain SQL migrations with `pg`, no ORM.** The key rules here (exclusion
  constraints, composite foreign keys, grants) are PostgreSQL features that an ORM
  would hide or not support. The cost is writing more SQL by hand.
- **Two database logins.** `medicore_owner` changes tables; `medicore_app` serves
  requests and cannot. A bug in the API therefore cannot drop a table or edit the audit log.
- **`hospital_id` on business tables from day one.** The handbook requires tenant
  isolation for AI features, and adding it later means rewriting every table.
