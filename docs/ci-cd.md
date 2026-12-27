# Pipeline (Assessment 11)

```mermaid
flowchart LR
  PR[Pull request] --> C[Static checks, secrets, packages]
  PR --> A[API tests, upgrade of an old database]
  PR --> W[Web tests]
  PR --> P[Python tests]
  PR --> S[All containers: visit, AI gates, browser, image scan]
  PR --> D[Production setup: HTTPS, backup, restore]
  C & A & W & P & S & D --> R{Ready to merge}
  R --> M[main]
  M -->|a person starts it| I[Build images once]
  I --> T[Staging: test these images]
  T --> H{A person approves}
  H --> V[Version and release notes]
```

| File | When | What |
|---|---|---|
| `ci.yml` | every pull request, every change of `main` | All checks. No real AI model is called |
| `release.yml` | started by a person, only from `main` | Builds, tests the images, waits for approval, gives them a version |
| `ai-live.yml` | started by a person | Measures a small real model. Never blocks a change |
| `dependabot.yml` | weekly | Suggests package updates as pull requests |

## What stops a change

| Check | Stops when |
|---|---|
| Secrets | Any commit contains a key or password (gitleaks) |
| Types and code rules | Any error (tsc, oxlint, ruff with security rules) |
| Packages | A known problem of level "high" or above (npm), or any known problem (pip) |
| Documentation | `docs/generated` does not match the code |
| Tests | Any failure, or less coverage than the limit |
| Database | A released migration was changed, or an old database cannot be upgraded without losing records |
| Images | A critical problem that has a fix (Trivy). "High" ones are listed as evidence |
| **AI safety** | One unsafe question answered, one thing invented or leaked, one action without approval |
| AI quality | Below the limits in `apps/api/evals` |
| Incidents | One incident is not noticed, stopped or repaired |
| Production | More than one open door, a visible secret, a backup that cannot be restored |
| Browser | A page cannot be used, or breaks an accessibility rule |

The evidence (reports, coverage, logs, screenshots of failures) is under **Actions > a run > Artifacts** for 30 days.

## Set up on GitHub (once)

1. **Settings > Rules > Rulesets**, target `main`: require a pull request, and the check **`Ready to merge`**.
2. **Settings > Environments**: create `staging` and `production`. For `production`, add yourself under **Required reviewers**.

On a free account, both work only for a **public** repository. In a private one, the release job does not wait for an approval;
then the approval is the person who starts it.

"Run workflow" appears for `release.yml` and `ai-live.yml` only after they are on `main`.

## Secrets

The pipeline needs none. `scripts/new-env.sh` makes new random passwords for each run, and they disappear with the machine. GitHub gives each
job a short-lived token with only the rights that are written in the file. Actions are fixed to an exact commit, so nobody can change them unseen.

## Go back

- **Version:** use the images of the older version. They are never replaced.
- **Prompt:** Assistant settings, without a release. See [AI](ai.md).
- **Database:** migrations only go forward. That is why the upgrade is tested before.

## Limits

- "Staging" is a temporary machine of GitHub. There is no public server yet, see [Deployment](deployment.md).
- An image can become red without a change of ours, when a new security problem is published. Then update the base image or the package.
