// Working hours, leave and waiting-list offers. Used by the API and the worker.
import type pg from 'pg';
import { one, rows, transaction, type Queryable } from './db.js';
import { AppError, notFound } from './errors.js';
import { notify } from './messages.js';

/**
 * Stops the doctor's hours or leave changing while a booking is being made.
 * Bookings share the lock; a change of hours or leave needs it alone.
 */
export async function lockDoctor(db: Queryable, hospitalId: string, providerId: string, mode: 'booking' | 'change') {
  const doctor = await one(db, `SELECT s.id, h.time_zone,
      (SELECT u.is_active FROM users u WHERE u.id = s.user_id)
        AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = s.user_id AND r.role = 'doctor') AS bookable
    FROM staff s JOIN hospitals h ON h.id = s.hospital_id
    WHERE s.id = $1 AND s.hospital_id = $2 FOR ${mode === 'booking' ? 'SHARE' : 'UPDATE'} OF s`, [providerId, hospitalId]);
  return doctor;
}

type Time = string | Date;
/** Compares local clock times, because "09:00 to 17:00" means the hospital's own clock. */
export async function whyNotWorking(db: Queryable, providerId: string, startsAt: Time, endsAt: Time): Promise<'hours' | 'leave' | null> {
  const r = await one(db, `
    SELECT EXISTS (SELECT 1 FROM provider_schedules w WHERE w.provider_id = $1 AND w.weekday = extract(dow FROM t.s)
        AND t.s::date = t.e::date AND w.starts_local <= t.s::time AND w.ends_local >= t.e::time) AS working,
      EXISTS (SELECT 1 FROM provider_time_off o WHERE o.provider_id = $1 AND o.starts_at < $3 AND o.ends_at > $2) AS on_leave
    FROM (SELECT $2::timestamptz AT TIME ZONE h.time_zone AS s, $3::timestamptz AT TIME ZONE h.time_zone AS e
      FROM staff x JOIN hospitals h ON h.id = x.hospital_id WHERE x.id = $1) t`, [providerId, startsAt, endsAt]);
  if (!r?.working) return 'hours';
  return r.onLeave ? 'leave' : null;
}

/**
 * Bookings for one doctor (or one patient) go one after another. The rule in the database already prevents a double
 * booking, but when many people insert overlapping times at once, they block each other, and some wait for a long time.
 */
const queueUp = (db: Queryable, id: string) => db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);

export async function requireBookable(db: Queryable, hospitalId: string, providerId: string, startsAt: Time, endsAt: Time, patientId?: string) {
  await queueUp(db, providerId);
  if (patientId) await queueUp(db, patientId); // always after the doctor, so that two bookings never wait for each other
  const doctor = await lockDoctor(db, hospitalId, providerId, 'booking');
  if (!doctor?.bookable) throw new AppError(422, 'NOT_A_DOCTOR', 'Choose an active doctor of this hospital');
  const problem = await whyNotWorking(db, providerId, startsAt, endsAt);
  if (problem === 'hours') throw new AppError(422, 'OUTSIDE_WORKING_HOURS', 'The doctor does not work at this time');
  if (problem === 'leave') throw new AppError(422, 'DOCTOR_ON_LEAVE', 'The doctor is on leave at this time');
}

/** Free slots, by the hospital's local calendar. */
export async function freeSlots(db: Queryable, hospitalId: string, providerId: string, from: string, days: number) {
  const doctor = await one(db, `SELECT h.time_zone FROM staff s JOIN hospitals h ON h.id = s.hospital_id
      JOIN users u ON u.id = s.user_id AND u.is_active JOIN user_roles r ON r.user_id = u.id AND r.role = 'doctor'
    WHERE s.id = $1 AND s.hospital_id = $2`, [providerId, hospitalId]);
  if (!doctor) throw notFound();
  const slots = await rows(db, `
    WITH local AS (
      SELECT s, s + make_interval(mins => w.slot_minutes) AS e
      FROM generate_series($2::date::timestamp, $2::date::timestamp + make_interval(days => $3 - 1), interval '1 day') AS day
        JOIN provider_schedules w ON w.provider_id = $1 AND w.weekday = extract(dow FROM day)
        CROSS JOIN LATERAL generate_series(day + w.starts_local,
          day + w.ends_local - make_interval(mins => w.slot_minutes), make_interval(mins => w.slot_minutes)) AS s
    ), slot AS (
      SELECT s, e, s AT TIME ZONE $4 AS starts_at, e AT TIME ZONE $4 AS ends_at FROM local
    )
    SELECT starts_at, ends_at, to_char(s, 'YYYY-MM-DD HH24:MI') AS local_start FROM slot
    WHERE starts_at > now()
      AND starts_at AT TIME ZONE $4 = s AND ends_at - starts_at = e - s  -- skips hours lost when clocks change
      AND NOT EXISTS (SELECT 1 FROM provider_time_off o
        WHERE o.provider_id = $1 AND o.starts_at < slot.ends_at AND o.ends_at > slot.starts_at)
      AND NOT EXISTS (SELECT 1 FROM appointments a
        WHERE a.provider_id = $1 AND a.status NOT IN ('cancelled', 'no_show')
          AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(slot.starts_at, slot.ends_at, '[)'))
    ORDER BY starts_at`, [providerId, from, days, doctor.timeZone]);
  return { timeZone: doctor.timeZone as string, slots };
}

const systemAudit = (db: Queryable, hospitalId: string, action: string, entryId: string, patientId: string, requestId?: string) =>
  db.query(`INSERT INTO audit_logs (hospital_id, action, entity_type, entity_id, patient_id, outcome, request_id)
    VALUES ($1, $2, 'waitlist', $3, $4, 'allowed', $5)`, [hospitalId, action, entryId, patientId, requestId ?? null]);

/** patientId: the person who just gave the slot up, who should not be offered it again. */
export interface FreedSlot { hospitalId: string; providerId: string; startsAt: Date; endsAt: Date; patientId?: string }

/**
 * Offers a freed slot to the first suitable person on the waiting list. The slot is held
 * as an appointment, so the no-overlap rule protects it while the patient decides.
 */
export async function offerSlot(db: pg.PoolClient, slot: FreedSlot): Promise<boolean> {
  // Too close to the start: nobody would have a fair chance to answer.
  if (slot.startsAt.getTime() < Date.now() + 2 * 3_600_000) return false;
  await queueUp(db, slot.providerId);
  const doctor = await lockDoctor(db, slot.hospitalId, slot.providerId, 'booking');
  if (!doctor?.bookable || await whyNotWorking(db, slot.providerId, slot.startsAt, slot.endsAt)) return false;

  const queue = await rows(db, `SELECT w.id, w.patient_id FROM waitlist_entries w
    WHERE w.provider_id = $1 AND w.hospital_id = $2 AND w.status = 'waiting' AND w.patient_id IS DISTINCT FROM $6::uuid
      AND ($3::timestamptz AT TIME ZONE $5)::date BETWEEN w.from_date AND w.to_date
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.waitlist_entry_id = w.id AND a.starts_at = $3)
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = w.patient_id AND a.status NOT IN ('cancelled', 'no_show')
        AND a.starts_at < $4 AND a.ends_at > $3)
    ORDER BY w.created_at, w.id LIMIT 5 FOR UPDATE OF w SKIP LOCKED`,
  [slot.providerId, slot.hospitalId, slot.startsAt, slot.endsAt, doctor.timeZone, slot.patientId ?? null]);

  for (const entry of queue) {
    await db.query('SAVEPOINT offer');
    try {
      const held = await one(db, `INSERT INTO appointments (hospital_id, patient_id, provider_id, starts_at, ends_at, status, waitlist_entry_id)
        VALUES ($1, $2, $3, $4, $5, 'held', $6) RETURNING id`,
      [slot.hospitalId, entry.patientId, slot.providerId, slot.startsAt, slot.endsAt, entry.id]);
      await db.query(`UPDATE waitlist_entries SET status = 'offered', appointment_id = $2,
        offer_expires_at = least(now() + interval '2 hours', $3::timestamptz - interval '1 hour') WHERE id = $1`,
      [entry.id, held!.id, slot.startsAt]);
      await systemAudit(db, slot.hospitalId, 'waitlist.offer', entry.id, entry.patientId);
      await notify(db, 'waitlist_offer', held!.id);
      await db.query('RELEASE SAVEPOINT offer');
      return true;
    } catch (err) {
      // Someone booked in the same moment. Undo only this offer and try the next person.
      if ((err as { code?: string }).code !== '23P01') throw err;
      await db.query('ROLLBACK TO SAVEPOINT offer');
    }
  }
  return false;
}

/** Takes an offer back (declined or too late) and passes the slot to the next person. */
export async function withdrawOffer(db: pg.PoolClient, entry: { id: string; appointmentId: string }, next: 'waiting' | 'cancelled') {
  await db.query('UPDATE waitlist_entries SET status = $2, appointment_id = NULL, offer_expires_at = NULL WHERE id = $1', [entry.id, next]);
  const slot = await one(db, `UPDATE appointments SET status = 'cancelled' WHERE id = $1
    RETURNING hospital_id, provider_id, starts_at, ends_at`, [entry.appointmentId]);
  await offerSlot(db, slot as FreedSlot);
}

/** Worker job. Safe to run twice or in several copies: each expired offer is locked by one of them. */
export async function expireOffers(pool: pg.Pool): Promise<number> {
  for (let done = 0; ; done++) {
    const found = await transaction(pool, async (db) => {
      const entry = await one(db, `SELECT id, appointment_id, hospital_id, patient_id FROM waitlist_entries
        WHERE status = 'offered' AND offer_expires_at <= now() ORDER BY offer_expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!entry) return false;
      await systemAudit(db, entry.hospitalId, 'waitlist.expire', entry.id, entry.patientId);
      await withdrawOffer(db, entry as { id: string; appointmentId: string }, 'waiting');
      return true;
    });
    if (!found) return done;
  }
}
