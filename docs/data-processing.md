# Data processing (Assessment 05)

Reads lab and appointment CSV files, rejects bad rows with a reason, converts units and
writes a report. All sample data is invented.

```mermaid
flowchart LR
  F[CSV file] --> A{File readable?} -- no --> X[Stop with one clear message]
  A -- yes --> B{Row valid?} -- no --> R[rejected.csv]
  B -- yes --> C[Convert unit] --> M[Calculations] --> P[report.json]
```

## Use it

- Samples: `docker compose run --rm process-samples`
- On screen: log in as the lab or the administrator and open **Check a file**
- Own files, from `apps/analytics` with Python 3.13:
  `python -m app.processing --labs labs.csv --appointments visits.csv --out out`

Exit code 0 means that all files were read, 2 that a file could not be used.

## Sample input and output

`apps/analytics/samples` holds two input files and, in `expected`, the exact output. The
files contain one example of each common mistake. A test compares the output with `expected`.

## What is checked

| Level | Checks |
|---|---|
| File | Empty, over 20 MB, not UTF-8, missing or double columns, broken quotes |
| Row | Number of columns, missing values, text length, same id twice |
| Lab | Known test, allowed unit, possible value after conversion, reference limits, result after order |
| Appointment | Known status, check-in before visit, both times for a completed visit |
| Time | Real date, and a time zone is required |

## Decisions

- **A bad row never stops the good rows.** Each rejected row has a line number, column and reason.
- **The rejected value is never written out,** because it could be personal data.
- **Nothing is guessed.** A time without a time zone is rejected, because a guess could be hours wrong.
- **Units use exact decimals.** Tests and factors are in `app/reference/lab_tests.json`, which has a
  version and is checked at the start. Its limits only catch typing mistakes. They are not medical guidance.
- **No pandas.** Checking row by row gives an exact reason for each mistake, and the speed is sufficient.
- **The output file is swapped in at the end,** so a crash leaves no half-written report.

## Benchmark

`python -m app.benchmark` creates 50,000 lab rows, measures the time and compares the median with
Python's `statistics` module. During development it took about 0.4 seconds (about 125,000 rows
per second). The result depends on the computer.

## Limits

- Four invented lab tests are known. Add others in the reference file.
- A whole file is kept in memory, so the size is limited to 20 MB (2 MB on screen).
- Files are checked and reported, not imported into the MediCore database.
