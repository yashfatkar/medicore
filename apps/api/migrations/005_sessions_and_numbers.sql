-- Login sessions, record numbers, and a stricter link for lab corrections.

CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

-- Only a hash is stored, so a leaked database does not leak usable tokens.
CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at    timestamptz
);
CREATE INDEX refresh_tokens_session_idx ON refresh_tokens (session_id);

-- Next patient and invoice number for each hospital.
CREATE TABLE hospital_counters (
  hospital_id uuid NOT NULL REFERENCES hospitals (id),
  kind        text NOT NULL CHECK (kind IN ('patient', 'invoice')),
  value       bigint NOT NULL,
  PRIMARY KEY (hospital_id, kind)
);

-- A correction must belong to the same lab order as the result it corrects.
ALTER TABLE lab_results ADD UNIQUE (lab_order_id, id);
ALTER TABLE lab_results ADD FOREIGN KEY (lab_order_id, corrects_id)
  REFERENCES lab_results (lab_order_id, id);

GRANT SELECT, INSERT, UPDATE ON sessions, refresh_tokens, hospital_counters TO medicore_app;
