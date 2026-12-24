-- Provider availability and appointments.

-- Weekly working hours, in the hospital's local time. 0 = Sunday.
CREATE TABLE provider_schedules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL,
  provider_id  uuid NOT NULL,
  weekday      smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  starts_local time NOT NULL,
  ends_local   time NOT NULL,
  slot_minutes smallint NOT NULL DEFAULT 30 CHECK (slot_minutes BETWEEN 5 AND 240),
  CHECK (ends_local > starts_local),
  UNIQUE (provider_id, weekday, starts_local),
  FOREIGN KEY (hospital_id, provider_id) REFERENCES staff (hospital_id, id)
);

CREATE TABLE provider_time_off (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  reason      text,
  CHECK (ends_at > starts_at),
  FOREIGN KEY (hospital_id, provider_id) REFERENCES staff (hospital_id, id)
);
CREATE INDEX provider_time_off_idx ON provider_time_off (provider_id, starts_at);

CREATE TYPE appointment_status AS ENUM
  ('booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show');

CREATE TABLE appointments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL,
  patient_id  uuid NOT NULL,
  provider_id uuid NOT NULL,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  status      appointment_status NOT NULL DEFAULT 'booked',
  reason      text,
  created_by  uuid REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '8 hours'),
  UNIQUE (hospital_id, id, patient_id),
  FOREIGN KEY (hospital_id, patient_id)  REFERENCES patients (hospital_id, id),
  FOREIGN KEY (hospital_id, provider_id) REFERENCES staff (hospital_id, id),
  -- THE CAPSTONE RULE: one doctor, one patient at a time. PostgreSQL checks it
  -- even when two bookings arrive at the same moment. '[)' lets 10:00-10:30
  -- and 10:30-11:00 sit side by side.
  CONSTRAINT appointments_no_provider_overlap EXCLUDE USING gist (
    provider_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status NOT IN ('cancelled', 'no_show'))
);
CREATE INDEX appointments_provider_day_idx ON appointments (hospital_id, provider_id, starts_at);
CREATE INDEX appointments_patient_idx ON appointments (hospital_id, patient_id, starts_at DESC);

CREATE TRIGGER appointments_touch BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION touch_row();
