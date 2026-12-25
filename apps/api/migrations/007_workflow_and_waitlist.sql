-- Controlled status steps, one place at a time for patients, and the waiting list.

-- A patient cannot be with two doctors at the same time.
ALTER TABLE appointments ADD CONSTRAINT appointments_no_patient_overlap EXCLUDE USING gist (
  patient_id WITH =,
  tstzrange(starts_at, ends_at, '[)') WITH &&
) WHERE (status NOT IN ('cancelled', 'no_show'));

-- Every allowed step. Anything else is refused by the trigger below,
-- no matter which program sends the change.
CREATE TABLE allowed_transitions (
  entity      text NOT NULL,
  from_status text NOT NULL,
  to_status   text NOT NULL,
  PRIMARY KEY (entity, from_status, to_status)
);
INSERT INTO allowed_transitions VALUES
  ('appointments', 'held', 'booked'),
  ('appointments', 'held', 'cancelled'),
  ('appointments', 'booked', 'checked_in'),
  ('appointments', 'booked', 'cancelled'),
  ('appointments', 'booked', 'no_show'),
  ('appointments', 'checked_in', 'in_progress'),
  ('appointments', 'checked_in', 'cancelled'),
  ('appointments', 'in_progress', 'completed'),
  ('appointments', 'in_progress', 'cancelled'),
  ('encounters', 'open', 'completed'),
  ('encounters', 'open', 'cancelled'),
  ('prescriptions', 'draft', 'active'),
  ('prescriptions', 'draft', 'cancelled'),
  ('prescriptions', 'active', 'completed'),
  ('prescriptions', 'active', 'cancelled'),
  ('lab_orders', 'ordered', 'collected'),
  ('lab_orders', 'ordered', 'cancelled'),
  ('lab_orders', 'collected', 'resulted'),
  ('lab_orders', 'collected', 'cancelled');

CREATE FUNCTION check_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM allowed_transitions
      WHERE entity = TG_TABLE_NAME AND from_status = OLD.status::text AND to_status = NEW.status::text) THEN
    RAISE EXCEPTION '% cannot change from % to %', TG_TABLE_NAME, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'allowed_transitions';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER appointments_transition BEFORE UPDATE OF status ON appointments FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION check_transition();
CREATE TRIGGER encounters_transition BEFORE UPDATE OF status ON encounters FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION check_transition();
CREATE TRIGGER prescriptions_transition BEFORE UPDATE OF status ON prescriptions FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION check_transition();
CREATE TRIGGER lab_orders_transition BEFORE UPDATE OF status ON lab_orders FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION check_transition();

CREATE TYPE waitlist_status AS ENUM ('waiting', 'offered', 'booked', 'cancelled');

CREATE TABLE waitlist_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id      uuid NOT NULL,
  patient_id       uuid NOT NULL,
  provider_id      uuid NOT NULL,
  from_date        date NOT NULL,           -- hospital's local dates
  to_date          date NOT NULL,
  status           waitlist_status NOT NULL DEFAULT 'waiting',
  appointment_id   uuid UNIQUE,             -- the held or booked appointment
  offer_expires_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (to_date >= from_date),
  CHECK ((status = 'offered') = (offer_expires_at IS NOT NULL)),
  CHECK ((status IN ('offered', 'booked')) = (appointment_id IS NOT NULL)),
  FOREIGN KEY (hospital_id, patient_id)  REFERENCES patients (hospital_id, id),
  FOREIGN KEY (hospital_id, provider_id) REFERENCES staff (hospital_id, id),
  FOREIGN KEY (hospital_id, appointment_id, patient_id) REFERENCES appointments (hospital_id, id, patient_id)
);
CREATE UNIQUE INDEX waitlist_one_active_idx ON waitlist_entries (patient_id, provider_id)
  WHERE status IN ('waiting', 'offered');
CREATE INDEX waitlist_queue_idx  ON waitlist_entries (provider_id, created_at) WHERE status = 'waiting';
CREATE INDEX waitlist_expiry_idx ON waitlist_entries (offer_expires_at) WHERE status = 'offered';
CREATE TRIGGER waitlist_touch BEFORE UPDATE ON waitlist_entries FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Remembers which entry a slot was offered to, so nobody is offered the same slot twice.
ALTER TABLE appointments ADD COLUMN waitlist_entry_id uuid REFERENCES waitlist_entries (id);
CREATE INDEX appointments_waitlist_idx ON appointments (waitlist_entry_id) WHERE waitlist_entry_id IS NOT NULL;

GRANT SELECT ON allowed_transitions TO medicore_app;
GRANT SELECT, INSERT, UPDATE ON waitlist_entries TO medicore_app;
