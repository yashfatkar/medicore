## What changed and why

Closes #

## How I tested it

## Review checklist
- [ ] Tests cover success, invalid input and a failure path
- [ ] No secrets, and synthetic data only

### If this touches login, roles, consent or audit
- [ ] A test proves that a user without permission is refused
- [ ] The access is written to the audit log

### If this changes a prompt, a model, a safety rule or a sample document
- [ ] The prompt has a new version file; no approved version was edited
- [ ] `registry.json` says who owns it and why it changed
- [ ] Result of `ai-eval` before and after:
- [ ] One example answer before and after:
- [ ] Effect on tokens and time:

### If this changes the database
- [ ] It is a new migration file; no applied file was edited
- [ ] It works on a database that already contains data
- [ ] New tables have `hospital_id`, composite foreign keys and explicit grants
