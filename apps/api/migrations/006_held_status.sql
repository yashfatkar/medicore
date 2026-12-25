-- "held": a slot kept for a waiting-list patient until they answer.
-- PostgreSQL needs a new enum value to be saved before it can be used,
-- so this is a separate file from 007.
ALTER TYPE appointment_status ADD VALUE 'held' BEFORE 'booked';
