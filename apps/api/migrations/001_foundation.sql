-- Hospitals, users, staff and patients.
-- Every business table carries hospital_id. Composite foreign keys
-- (hospital_id, x_id) make it impossible to link rows of two hospitals.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE hospitals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  time_zone   text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id   uuid NOT NULL REFERENCES hospitals (id),
  email         text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  -- NULL means "cannot log in yet". Login arrives in Part 2.
  password_hash text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email),
  UNIQUE (hospital_id, id)
);

CREATE TYPE user_role AS ENUM ('patient', 'receptionist', 'doctor', 'nurse',
  'lab_technician', 'billing_officer', 'administrator');

CREATE TABLE user_roles (
  user_id    uuid NOT NULL REFERENCES users (id),
  role       user_role NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE departments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id uuid NOT NULL REFERENCES hospitals (id),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  UNIQUE (hospital_id, name),
  UNIQUE (hospital_id, id)
);

CREATE TABLE staff (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id   uuid NOT NULL,
  user_id       uuid NOT NULL UNIQUE,
  department_id uuid,
  full_name     text NOT NULL CHECK (length(trim(full_name)) > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id),
  FOREIGN KEY (hospital_id, user_id) REFERENCES users (hospital_id, id),
  FOREIGN KEY (hospital_id, department_id) REFERENCES departments (hospital_id, id)
);
CREATE INDEX staff_department_idx ON staff (hospital_id, department_id);

CREATE TABLE patients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id   uuid NOT NULL REFERENCES hospitals (id),
  user_id       uuid UNIQUE,            -- NULL when the patient has no portal login
  mrn           text NOT NULL,          -- medical record number, unique per hospital
  full_name     text NOT NULL CHECK (length(trim(full_name)) > 0),
  date_of_birth date NOT NULL CHECK (date_of_birth >= DATE '1900-01-01'),
  sex           text NOT NULL CHECK (sex IN ('female', 'male', 'other', 'unknown')),
  phone         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, mrn),
  UNIQUE (hospital_id, id),
  FOREIGN KEY (hospital_id, user_id) REFERENCES users (hospital_id, id)
);
CREATE INDEX patients_name_idx ON patients (hospital_id, lower(full_name));

CREATE TRIGGER users_touch    BEFORE UPDATE ON users    FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER staff_touch    BEFORE UPDATE ON staff    FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER patients_touch BEFORE UPDATE ON patients FOR EACH ROW EXECUTE FUNCTION touch_row();
