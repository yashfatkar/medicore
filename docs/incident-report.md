# Incident reports (Assessment 15)

**These were exercises** on 27 December 2026, on the training system, with invented data. `incident-drill` caused them. Times are from that run;
the test tool reacts much faster than people would.

## Main report: a new prompt makes the AI helper run in circles

| | |
|---|---|
| Level | 2: an important part did not work, but there was another way |
| Affected | 3 patients who asked the helper. No appointment was changed |
| From the first failure to the stop | about 1 second in the exercise |
| Cost | 10,611 tokens of the test model, 5% of the daily limit |

**What happened**

| Time | Event |
|---|---|
| 0 s | An administrator activates the helper prompt `drill` under Assistant settings |
| +0 s | Three patients ask for an appointment. Each run asks for the list of doctors again and again, and stops after 8 steps |
| +1 s | Alert `agent_runaway`. The system switches the helper off by itself |
| +1 s | A booking on the normal page is tried and works |
| +1 s | The request ids lead to `ai_runs`, which names the prompt `agent/drill` |
| +1 s | Back to the approved prompt, helper on. It works and asks for approval |
| +2 s | Data check: 6 questions, no problem |

**Cause.** The prompt had lost the rules about when to stop. The deeper cause: a prompt could be activated **without an evaluation**.

**What went well.** The limit of 8 steps held. Nothing could be changed without approval. The alert and the stop needed no person. The way back needed no release.

**What did not go well.** The first version of the automatic stop worked only once: if somebody switched the helper on without repairing it, the old alert was still
open, and the helper was not stopped again. The second run of the exercise showed this. It is repaired.

| Action | State |
|---|---|
| Count from the last change of the settings, so that the stop works every time | Done, test in `ops.test.ts` |
| Broken prompt is only offered with `AI_DRILLS=true` | Done, test in `test_ai.py` |
| `agent-eval` before a prompt is approved | Done in the pipeline; the page does not force it yet |
| Let the page refuse a version without a good evaluation | Open |

## A real problem that the exercise found: bookings blocked each other

**What happened.** The exercise "30 bookings at the same moment" passed at first, and failed when it was repeated. Nobody was booked twice. But up to 8 of the 30 people
got "Something went wrong", some only after **43 seconds**.

**Found with** the status codes in the log of the API, and the message `deadlock detected`.

**Cause.** The rule in the database makes each new booking wait for the others with an overlapping time. With many at once, they waited for each other in a circle.
PostgreSQL ends such a circle after one second by stopping one of them, and the API tried again, up to 5 times.

**Why no test found it.** The older test used 10 bookings and few connections. The problem needs many.

| Action | State |
|---|---|
| Bookings for one doctor or patient queue up in order (`queueUp` in `scheduling.ts`). The rule in the database stays | Done: 30 bookings in about 1 second |
| When it still happens, a clear answer: nothing was saved | Done |
| Test with 40 bookings and 20 connections that also reads the deadlock counter of the database | Done. Without the repair it failed in 3 of 4 runs, so it depends a little on timing |

## The five other incidents

| Incident | Noticed by | What stopped it | Result | Test |
|---|---|---|---|---|
| **Access without permission.** A doctor tries 25 times to open the records of a patient who is not in his care | Alert `denied_access` after 2 s | Every attempt refused with 404. Account switched off, session ended at once | 25 entries in the audit log, **0 records seen** | `ops.test.ts`, `access.test.ts` |
| **Same time booked by many.** 30 bookings at the same moment | Answer 409 to the others | Rule in the database (exclusion constraint) | **1 booking**, 29 clear answers | `api.test.ts`, `ops.test.ts` |
| **Messages late.** The provider is broken | Alert `messages_late` | Bookings go on. Messages wait in the database | Delivered after the repair, none lost | `exchange.test.ts`, `ops.test.ts` |
| **Database stops** | `/ready` answers 503 | Safe answer: "Nothing was saved" | The same request sent twice: **1 booking**. No restart needed | `ops.test.ts` |
| **Lab result for the wrong patient.** The label belongs to somebody else | Answer `PATIENT_MISMATCH` | Nothing is saved | A wrong number was corrected with a new entry; the old one stays visible | `api.test.ts` |

In the message incident, the age of the message was moved back by 15 minutes, so that nobody had to wait for the limit of 10 minutes.

**Found on the way:** before this part, the API answered an outage of the database with "Something went wrong" (500). Nobody could know whether the booking was saved. Now it
says that nothing was saved and that trying again is safe (503, `TEMPORARILY_UNAVAILABLE`).

## Template

```
Title, level, date, who was affected and how many
Timeline: caused, noticed, stopped, repaired
Cause, and the cause behind it
What went well, what did not
Actions: what, who, until when, which test
Data check: result
```
