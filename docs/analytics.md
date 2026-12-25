# Reports (Assessment 06)

```mermaid
sequenceDiagram
  Administrator->>Express API: GET /reports/wait-times
  Express API->>Express API: Check login and role
  Express API->>PostgreSQL: Only the needed columns of this hospital
  Express API->>FastAPI: Times, with a secret key
  FastAPI-->>Express API: Medians and totals
  Express API->>PostgreSQL: Audit entry
  Express API-->>Administrator: Report
```

| Report | Meaning |
|---|---|
| Utilization | Booked minutes inside working hours, divided by working hours without leave |
| Wait times | Check-in to the start of the visit |
| Lab turnaround | Order to the first result. A later correction does not count |
| Population | Different patients seen, by age group and by sex |

The service gives **no diagnoses and no treatment advice**.

## Decisions

- **FastAPI has no database access.** Express decides who may ask and which columns leave. Names,
  patient numbers and contact details of patients are never sent, and a test checks this.
- **Two locks.** The service has no public port, and each report needs `ANALYTICS_KEY`.
- **Median and "9 of 10" instead of the average,** because one very long wait distorts an average.
- **Small groups are hidden.** Fewer than 5 patients in a group could be recognised. If only one group
  were hidden, the total would give it away, so the next smallest is hidden too.
- **Left-out records are always shown.** A report never drops bad data silently.
- **Reports cannot stop the hospital.** They end after 8 seconds, at most 6 run at once for each API copy,
  and an error only affects the Reports page.
- **The same calculations serve the files and the service** (`app/metrics.py`).

## Limits

- Utilization uses today's working hours, also for past weeks, because old hours are not kept.
- The longest period is 92 days and 50,000 records.
- Comparing two overlapping periods could still reveal a small group. Only administrators have access,
  and every report is in the audit log.
- `seed-history` uses fixed invented patterns. Its numbers say nothing about real hospitals.
