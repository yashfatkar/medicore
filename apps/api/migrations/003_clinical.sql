-- Encounters, diagnoses, prescriptions and lab work.
-- patient_id is part of the foreign keys, so a lab result or prescription
-- can never be attached to a different patient from its parent record.

CREATE TYPE encounter_status AS ENUM ('open', 'completed', 'cancelled');

CREATE TABLE encounters (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id    uuid NOT NULL,
  patient_id     uuid NOT NULL,
  provider_id    uuid NOT NULL,
  appointment_id uuid UNIQUE,           -- NULL for a walk-in
  status         encounter_status NOT NULL DEFAULT 'open',
  notes          text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK ((status = 'open') = (ended_at IS NULL)),
  UNIQUE (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, patient_id)  REFERENCES patients (hospital_id, id),
  FOREIGN KEY (hospital_id, provider_id) REFERENCES staff (hospital_id, id),
  FOREIGN KEY (hospital_id, appointment_id, patient_id)
    REFERENCES appointments (hospital_id, id, patient_id)
);
CREATE INDEX encounters_patient_idx  ON encounters (hospital_id, patient_id, started_at DESC);
CREATE INDEX encounters_provider_idx ON encounters (hospital_id, provider_id, started_at DESC);

CREATE TABLE diagnoses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL,
  encounter_id uuid NOT NULL,
  patient_id   uuid NOT NULL,
  code         text NOT NULL,
  description  text NOT NULL,
  is_primary   boolean NOT NULL DEFAULT false,
  recorded_by  uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (encounter_id, code),
  FOREIGN KEY (hospital_id, encounter_id, patient_id)
    REFERENCES encounters (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, recorded_by) REFERENCES staff (hospital_id, id)
);
CREATE UNIQUE INDEX diagnoses_one_primary_idx ON diagnoses (encounter_id) WHERE is_primary;

CREATE TYPE prescription_status AS ENUM ('draft', 'active', 'completed', 'cancelled');

CREATE TABLE prescriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id   uuid NOT NULL,
  encounter_id  uuid NOT NULL,
  patient_id    uuid NOT NULL,
  prescribed_by uuid NOT NULL,
  status        prescription_status NOT NULL DEFAULT 'draft',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (hospital_id, encounter_id, patient_id)
    REFERENCES encounters (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, prescribed_by) REFERENCES staff (hospital_id, id)
);
CREATE INDEX prescriptions_patient_idx   ON prescriptions (hospital_id, patient_id, created_at DESC);
CREATE INDEX prescriptions_encounter_idx ON prescriptions (encounter_id);

CREATE TABLE prescription_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id uuid NOT NULL REFERENCES prescriptions (id),
  medication      text NOT NULL CHECK (length(trim(medication)) > 0),
  dose            text NOT NULL CHECK (length(trim(dose)) > 0),
  frequency       text NOT NULL CHECK (length(trim(frequency)) > 0),
  duration_days   smallint NOT NULL CHECK (duration_days BETWEEN 1 AND 365)
);
CREATE INDEX prescription_items_parent_idx ON prescription_items (prescription_id);

CREATE TYPE lab_order_status AS ENUM ('ordered', 'collected', 'resulted', 'cancelled');

CREATE TABLE lab_orders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL,
  encounter_id uuid NOT NULL,
  patient_id   uuid NOT NULL,
  ordered_by   uuid NOT NULL,
  test_code    text NOT NULL,
  test_name    text NOT NULL,
  status       lab_order_status NOT NULL DEFAULT 'ordered',
  ordered_at   timestamptz NOT NULL DEFAULT now(),
  collected_at timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (collected_at IS NULL OR collected_at >= ordered_at),
  UNIQUE (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, encounter_id, patient_id)
    REFERENCES encounters (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, ordered_by) REFERENCES staff (hospital_id, id)
);
CREATE INDEX lab_orders_patient_idx ON lab_orders (hospital_id, patient_id, ordered_at DESC);
CREATE INDEX lab_orders_queue_idx   ON lab_orders (hospital_id, ordered_at)
  WHERE status IN ('ordered', 'collected');

CREATE TABLE lab_results (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id     uuid NOT NULL,
  lab_order_id    uuid NOT NULL,
  patient_id      uuid NOT NULL,
  value_numeric   numeric,
  value_text      text,
  unit            text,
  reference_low   numeric,
  reference_high  numeric,
  -- A correction is a new row pointing at the old one; history is kept.
  corrects_id     uuid UNIQUE REFERENCES lab_results (id),
  recorded_by     uuid NOT NULL,
  resulted_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(value_numeric, value_text) = 1),
  CHECK (value_numeric IS NULL OR unit IS NOT NULL),
  CHECK (reference_low IS NULL OR reference_high IS NULL OR reference_low <= reference_high),
  FOREIGN KEY (hospital_id, lab_order_id, patient_id)
    REFERENCES lab_orders (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, recorded_by) REFERENCES staff (hospital_id, id)
);
CREATE INDEX lab_results_order_idx ON lab_results (lab_order_id);
-- Only one original result per order; anything later must be a correction.
CREATE UNIQUE INDEX lab_results_one_original_idx ON lab_results (lab_order_id)
  WHERE corrects_id IS NULL;

CREATE TRIGGER encounters_touch    BEFORE UPDATE ON encounters    FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER prescriptions_touch BEFORE UPDATE ON prescriptions FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER lab_orders_touch    BEFORE UPDATE ON lab_orders    FOR EACH ROW EXECUTE FUNCTION touch_row();
