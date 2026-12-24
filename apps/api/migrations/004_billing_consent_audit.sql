-- Billing, consent, audit and idempotency. Money is stored in paise.

CREATE TYPE invoice_status AS ENUM ('draft', 'issued', 'paid', 'void');

CREATE TABLE invoices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL,
  patient_id   uuid NOT NULL,
  encounter_id uuid,
  number       text NOT NULL,
  status       invoice_status NOT NULL DEFAULT 'draft',
  currency     char(3) NOT NULL DEFAULT 'INR',
  issued_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('issued', 'paid') OR issued_at IS NOT NULL),
  UNIQUE (hospital_id, number),
  UNIQUE (hospital_id, id),
  FOREIGN KEY (hospital_id, patient_id) REFERENCES patients (hospital_id, id),
  FOREIGN KEY (hospital_id, encounter_id, patient_id)
    REFERENCES encounters (hospital_id, id, patient_id)
);
CREATE INDEX invoices_patient_idx ON invoices (hospital_id, patient_id, created_at DESC);

CREATE TABLE invoice_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id       uuid NOT NULL REFERENCES invoices (id),
  description      text NOT NULL,
  quantity         integer NOT NULL CHECK (quantity > 0),
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise >= 0),
  total_paise      bigint GENERATED ALWAYS AS (quantity * unit_price_paise) STORED
);
CREATE INDEX invoice_lines_parent_idx ON invoice_lines (invoice_id);

-- Simulated payments only. No card or bank details are ever stored.
CREATE TABLE payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reference    text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, reference),
  FOREIGN KEY (hospital_id, invoice_id) REFERENCES invoices (hospital_id, id)
);
CREATE INDEX payments_invoice_idx ON payments (invoice_id);

CREATE TYPE consent_scope AS ENUM ('treatment', 'data_sharing', 'notifications', 'ai_assistance');

CREATE TABLE consents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL,
  patient_id  uuid NOT NULL,
  scope       consent_scope NOT NULL,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,
  revoked_at  timestamptz,
  recorded_by uuid REFERENCES users (id),
  CHECK (expires_at IS NULL OR expires_at > granted_at),
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at),
  FOREIGN KEY (hospital_id, patient_id) REFERENCES patients (hospital_id, id)
);
-- At most one unrevoked consent per patient and scope. History rows remain.
CREATE UNIQUE INDEX consents_one_active_idx ON consents (patient_id, scope)
  WHERE revoked_at IS NULL;

CREATE TABLE audit_logs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hospital_id   uuid NOT NULL REFERENCES hospitals (id),
  actor_user_id uuid REFERENCES users (id),   -- NULL for system jobs
  action        text NOT NULL,                -- e.g. 'patient.read'
  entity_type   text NOT NULL,
  entity_id     uuid,
  patient_id    uuid,
  outcome       text NOT NULL CHECK (outcome IN ('allowed', 'denied', 'failed')),
  reason        text,
  request_id    text,
  metadata      jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (hospital_id, patient_id) REFERENCES patients (hospital_id, id)
);
CREATE INDEX audit_logs_patient_idx ON audit_logs (hospital_id, patient_id, created_at DESC);
CREATE INDEX audit_logs_actor_idx   ON audit_logs (hospital_id, actor_user_id, created_at DESC);

CREATE FUNCTION audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END $$;
CREATE TRIGGER audit_logs_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_is_append_only();

-- Lets the API answer a repeated request without doing the work twice.
CREATE TABLE idempotency_keys (
  user_id       uuid NOT NULL REFERENCES users (id),
  key           text NOT NULL CHECK (length(key) BETWEEN 8 AND 200),
  request_hash  text NOT NULL,
  response_code smallint,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

CREATE TRIGGER invoices_touch BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Least privilege for the login the API uses. It cannot change tables, and it
-- can only add to and read the audit log. Later migrations grant explicitly.
GRANT USAGE ON SCHEMA public TO medicore_app;
GRANT SELECT, INSERT, UPDATE ON users, departments, staff, patients,
  provider_schedules, provider_time_off, appointments, encounters, diagnoses,
  prescriptions, prescription_items, lab_orders, invoices, invoice_lines,
  consents, idempotency_keys TO medicore_app;
GRANT SELECT ON hospitals TO medicore_app;
GRANT SELECT, INSERT ON user_roles, lab_results, payments, audit_logs TO medicore_app;
GRANT DELETE ON user_roles, provider_schedules, provider_time_off,
  prescription_items, invoice_lines, idempotency_keys TO medicore_app;
