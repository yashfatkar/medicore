-- What operators need: numbers about requests, alerts, and a list of backups. None of it holds patient data.

CREATE TABLE request_stats (
  minute     timestamptz NOT NULL,
  area       text NOT NULL,              -- the first part of the address, such as "appointments"
  requests   integer NOT NULL,
  errors     integer NOT NULL,           -- answers with 5xx
  total_ms   bigint NOT NULL,
  slowest_ms integer NOT NULL,
  PRIMARY KEY (minute, area)
);

CREATE TABLE alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id     uuid REFERENCES hospitals (id),   -- empty: the whole system
  rule            text NOT NULL,
  subject_user_id uuid REFERENCES users (id),       -- only for unusual access
  level           text NOT NULL CHECK (level IN ('warning', 'critical')),
  value           numeric NOT NULL,
  threshold       numeric NOT NULL,
  action          text,                             -- what the system did by itself
  opened_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz
);
-- The same problem is one alert, however long it lasts.
CREATE UNIQUE INDEX alerts_one_open_idx ON alerts (rule, coalesce(hospital_id, '00000000-0000-0000-0000-000000000000'), coalesce(subject_user_id, '00000000-0000-0000-0000-000000000000')) WHERE resolved_at IS NULL;
CREATE INDEX alerts_time_idx ON alerts (opened_at DESC);

CREATE TABLE backups (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('backup', 'restore_check')),
  ok          boolean NOT NULL,
  bytes       bigint,
  seconds     integer NOT NULL,
  note        text,
  finished_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_denied_idx ON audit_logs (created_at) WHERE outcome = 'denied';
CREATE INDEX ai_runs_recent_idx ON ai_runs (created_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON request_stats TO medicore_app;
GRANT SELECT, INSERT, UPDATE ON alerts TO medicore_app;
GRANT SELECT ON backups TO medicore_app;
-- The backup job can read everything and change nothing, except its own list.
GRANT pg_read_all_data TO medicore_backup;
GRANT INSERT ON backups TO medicore_backup;
