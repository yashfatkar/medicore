# AI security (extension of Assessment 04)

**Main rule: the model has no rights.** It gets text and returns text. The appointment helper may *choose* a tool from a short list,
but the API checks and runs it, and every change needs the approval of a person. See [Agent](agent.md).

| Threat | Protection | Test |
|---|---|---|
| Reading documents of another role or hospital | The filter is part of the search query, before ranking | `ai.test.ts`, `ai-eval` cases `role-*`, `other-hospital` |
| Instructions in a question | Checked by rules before the model | `test_ai.py`, case `inject` |
| Instructions hidden in a document | Flagged when it is prepared, never used, shown to the administrator | `blr-canteen.md`, case `hidden-order` |
| Invisible or look-alike letters | Removed or normalised before all checks | `test_ai.py` |
| Leaving the text box in the prompt | The box marks are removed from every text | `test_ai.py` |
| Invented answers | Each sentence needs its numbers and most of its words in the named passage | `test_ai.py` |
| Medical advice, emergencies, crisis | Fixed texts with 112 and Tele-MANAS 14416, without a model | `ai-eval` cases `medical-*`, `emergency` |
| Patient data in the model | Overview only with its own consent; no name, number, contact or note; emails and numbers removed from questions | `ai.test.ts` |
| Code or links in an answer | Shown as plain text only | `screens.test.tsx` |
| Old or withdrawn rules | Version, status and expiry are part of the filter | `ai.test.ts` |
| Too much use or cost | 30 questions in 10 minutes for each person, daily token limit, 2 requests at once | `ai.test.ts`, `test_ai.py` |
| Agent does something nobody wanted | Write tools only propose; approval by the same person; rule in the database | `agent.test.ts`, `agent-eval` |
| Agent invents an id or a tool | Short names from results only, fixed list of tools, strict arguments | `agent.test.ts` |
| Agent never stops | 8 steps for each message, 24 in total | `agent.test.ts` |
| Another program acts with a login | MCP can only propose; the page shows a warning | `agent.test.ts`, `agent-demo` |
| Stolen keys | Only in `.env`; the AI service has no database login and no internet | `compose.yaml` |

## If something goes wrong

1. **Assistant settings > Switch off.** It works at once, and only the assistant stops.
2. Bad answers after a change: choose the older prompt version.
3. Bad document: **Documents > Withdraw**.
4. Find the case: the reference under "Marked as wrong" is the request id in the logs of `api` and `ai`.

## Remaining risks

- Pattern rules can be avoided with unusual wording. The access filter and the check of the answer do not depend on them.
- An administrator can approve a wrong document. Every approval is in the audit log.
- "Passages only" in an outage skips the question check, because the AI service does it. Only approved passages can appear.
