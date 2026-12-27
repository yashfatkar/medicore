-- Messages to patients and record exchange with other hospitals.
-- Both are "outbox" tables: the row is saved together with the event, and the
-- worker delivers it later. So nothing is lost when a partner is not reachable.

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- also the idempotency key for the provider
  hospital_id     uuid NOT NULL,
  patient_id      uuid NOT NULL,
  appointment_id  uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('booked', 'moved', 'cancelled', 'reminder', 'waitlist_offer')),
  channel         text NOT NULL CHECK (channel IN ('email', 'sms')),
  starts_at       timestamptz NOT NULL,   -- the time the message is about; a changed time makes it out of date
  once_key        text UNIQUE,            -- set for reminders, so each is created only once
  -- The address and the text are never stored here. They are read when the message is sent.
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped')),
  attempts        smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until    timestamptz,
  note            text,                   -- short reason code, never personal data
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  FOREIGN KEY (hospital_id, appointment_id, patient_id) REFERENCES appointments (hospital_id, id, patient_id)
);
CREATE INDEX messages_due_idx  ON messages (next_attempt_at) WHERE status IN ('queued', 'sending');
CREATE INDEX messages_list_idx ON messages (hospital_id, created_at DESC);

CREATE TABLE record_exchanges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id     uuid NOT NULL,
  patient_id      uuid NOT NULL,
  requested_by    uuid NOT NULL REFERENCES users (id),
  reason          text NOT NULL CHECK (length(trim(reason)) > 0),
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts        smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until    timestamptz,
  note            text,
  sent_counts     jsonb,                  -- how many of each kind, never the content
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  FOREIGN KEY (hospital_id, patient_id) REFERENCES patients (hospital_id, id)
);
CREATE INDEX record_exchanges_due_idx     ON record_exchanges (next_attempt_at) WHERE status IN ('queued', 'sending');
CREATE INDEX record_exchanges_patient_idx ON record_exchanges (patient_id, created_at DESC);
-- One open request per patient. Pressing the button twice cannot send twice.
CREATE UNIQUE INDEX record_exchanges_one_open_idx ON record_exchanges (patient_id) WHERE status IN ('queued', 'sending');

GRANT SELECT, INSERT, UPDATE ON messages, record_exchanges TO medicore_app;
