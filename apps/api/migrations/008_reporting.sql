-- Times and indexes for the operational reports.
ALTER TABLE appointments ADD COLUMN checked_in_at timestamptz;

-- Older check-ins: the audit log knows when they happened.
UPDATE appointments a SET checked_in_at = l.at
FROM (SELECT entity_id, min(created_at) AS at FROM audit_logs
      WHERE action = 'appointment.status' AND outcome = 'allowed' AND metadata->>'to' = 'checked_in' GROUP BY entity_id) l
WHERE l.entity_id = a.id;

CREATE FUNCTION note_check_in() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.checked_in_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER appointments_note_check_in BEFORE UPDATE OF status ON appointments FOR EACH ROW
  WHEN (NEW.status = 'checked_in' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION note_check_in();

CREATE INDEX appointments_period_idx ON appointments (hospital_id, starts_at);
CREATE INDEX encounters_period_idx   ON encounters (hospital_id, started_at);
CREATE INDEX lab_orders_period_idx   ON lab_orders (hospital_id, ordered_at);
