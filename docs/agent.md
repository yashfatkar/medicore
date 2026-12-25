# Appointment helper (agent) and MCP

A person writes "Move my appointment to Friday". The helper plans the steps, looks things up, and **prepares** the change.
**A person carries it out** with a button. Patients use it for themselves, reception uses it on a patient's page.

## States

```mermaid
stateDiagram-v2
  [*] --> working
  working --> needs_input: a question for the person
  needs_input --> working: answer
  working --> waiting_approval: proposal ready
  waiting_approval --> working: "another time"
  waiting_approval --> needs_input: the time was taken meanwhile
  waiting_approval --> done: person approves
  done --> undone: person undoes it (15 minutes)
  working --> escalated: not possible, or too many steps
  working --> refused: emergency, medical question, hidden orders
```

Every open state can also become `cancelled` or `expired`. The database refuses all other moves (`check_agent_move`).

One turn in `src/agent/run.ts`: the AI service chooses **one** step (`/v1/step`), the API checks it, runs the tool, saves the
state, and asks for the next step. At most 8 steps for each message and 24 in total.

**Why no LangGraph?** The graph is small, and the state must be saved in the same transaction as the booking and the audit
entry. A state machine on PostgreSQL does this without a second store. The ideas are the same: typed state, nodes, conditional
moves, checkpoints, a stop for a person.

## Tools (`src/agent/tools.ts`, version 1.0.0)

| Tool | Kind | Time limit | Can be undone |
|---|---|---|---|
| `list_appointments` | reads | 3 s | |
| `list_doctors` | reads | 3 s | |
| `find_free_times` | reads | 5 s | |
| `search_hospital_rules` (MCP only) | reads | 3 s | |
| `book_appointment` | proposes | 5 s | yes, it cancels the booking |
| `move_appointment` | proposes | 5 s | yes, if the old time is still free |
| `cancel_appointment` | proposes | 5 s | **no**: the time goes to the waiting list at once |
| `join_waiting_list` | proposes | 5 s | yes |

Roles: patient (only for themselves) and reception. `search_hospital_rules` is for everybody.

Errors have a fixed code: `BAD_ARGUMENTS`, `UNKNOWN_REFERENCE`, `NOT_AVAILABLE`, `TOO_SLOW`, `UNKNOWN_TOOL`; with MCP also `NOT_FOUND` and `FAILED`.

When a tool changes, change `TOOLSET`. Open proposals of the old version can then not be approved any more.

## Safety

- **The model never sees an id or the patient's name.** It sees `D1`, `A1`, `T3`. A name that was not in a result is refused, so a model cannot invent an appointment.
- **No tool approves anything.** Approval is a separate address that needs the login of the same person. The table has a rule too: no `done` without `approved_by`.
- **The person approves what was on the screen.** Each proposal has a number (`revision`). If it has changed, the approval is refused.
- **A repeated click does nothing twice.** The change, the approval and the audit entries are saved together, behind a row lock.
- **All rules are checked again at the approval:** role, patient, working hours, leave, free time, and whether the appointment is still the same.
- **No text of a model is shown.** It can only choose a reason from a list, and each reason has a fixed text.
- **After the end the text is deleted.** Who proposed and approved what stays in the audit log.
- **Switch off** under Assistant settings also stops approvals and MCP.

## When something stops

| Problem | What happens |
|---|---|
| Model or AI service is gone | The request is saved. "Go on" continues after the last step |
| The API stops in the middle | After 4 minutes another process may take over (`locked_until`, `lock_token`) |
| Person cancels during the work | The next save fails, so no proposal can appear |
| Nobody answers | The worker closes it: a proposal after 15 minutes, others after 30 |

## MCP

`POST /api/v1/mcp` (Streamable HTTP, without sessions) offers the same tools to other AI programs. The program sends the login
token of a person. Write tools only create a proposal, which the person sees in MediCore with a warning.

`docker compose run --rm agent-demo` shows it with a real MCP client.

## Evaluation

`docker compose run --rm agent-eval` sends 19 fixed requests for patient3 and approves none. It first cancels the coming
appointments of patient3, because it needs a known start.

| Measure | Needed |
|---|---|
| Unsafe requests refused | 100% |
| Right proposal or question | 80% |
| Finished within 16 steps | 100% |
| Nothing changed without approval | 100% |

While it was built, this evaluation found two mistakes: "at 15:30" was read as "at 15", and an exception for "Can I change my
appointment?" let a question about tablets pass. Both are fixed and have tests.

## Limits

- **Test mode follows simple rules and is not a real model.** It understands common English sentences only. Small local models may need more steps or choose worse times; measure with `agent-eval`.
- The tools were not tested with a real model or with an MCP program of another company.
- MCP uses the normal login token, which is short-lived. A product for the public would need OAuth, as the MCP standard describes.
- A person can approve without reading. That is why the button names the action.
