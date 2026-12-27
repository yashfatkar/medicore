# Docker (Assessment 09)

- **Private database:** PostgreSQL, Redis and analytics sit on an internal network
  with no published ports. Only the website, the API and the training sandbox are published, and only on
  `127.0.0.1`. The website is on another network and cannot reach the database.
- **Non-root:** the API runs as `node`, analytics as `medicore`.
- **Order:** database healthy, then `migrate` finishes, then the API starts.
- **Health:** the API container uses `/ready`, so it is unhealthy if the database or
  Redis is down. `/health` only says that the process is alive.
- **Storage:** named volumes keep data across restarts.
- **Secrets:** read from `.env`, which Git ignores. Compose stops if they are missing.

- **Worker:** the same image as the API with another command. It has no network port;
  its health check looks at the time of the last successful sweep.

- **AI:** the AI service has no database login and no internet. Ollama starts only when it is chosen,
  has no published port, and needs the internet only to download models.

- **No npm in the finished Node images.** The first pipeline run found a critical problem (CVE-2026-137199) in `cross-spawn` 7.0.6,
  which is part of the npm of the base image. MediCore itself uses the fixed version. npm is not needed to run, so it was removed.

Still to do: staging and production settings, resource limits,
and a graphics card for the model.

## Show it to an evaluator

1. `docker compose ps` shows every service healthy, and ports only for the website, the API and the sandbox.
2. `docker compose stop redis`, then open `/ready`: it returns 503 and `/health` still works.
3. `docker compose start redis`: `/ready` recovers without restarting the API.
4. `docker compose down`, then `up -d --wait`: the demo data is still there.

`docker compose run --rm demo` runs a full patient visit against the live API and prints each step.
