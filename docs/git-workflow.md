# Git workflow (Assessment 10)

1. Open an issue for the work.
2. Create a branch, for example `feat/12-login`.
3. Make small commits, for example `feat(api): add login`.
4. Open a pull request and fill in the checklist.
5. Merge after review.

## Protect `main` on GitHub

Repository **Settings > Rules > Rulesets > New branch ruleset**, target `main`:
- require a pull request with 1 approval
- require the status check `Ready to merge` (see [Pipeline](ci-cd.md))
- require review from Code Owners
- block force pushes

First put your username in `.github/CODEOWNERS`. GitHub does not let you approve your
own pull request, so you need a second person (a classmate or mentor) as reviewer.
On a free account, rulesets work on public repositories; private ones may need a paid plan.

Changes to access control or clinical tables always need the extra sections of the
pull request checklist.
