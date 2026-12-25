// Appointment messages by email and SMS.
import type pg from 'pg';
import type { Logger } from 'pino';
import { activeConsent } from './access.js';
import { one, type Queryable, type Row } from './db.js';
import { deliverDue, type Outcome } from './outbox.js';
import { callPartner, type PartnerSettings } from './partner.js';

export type MessageKind = 'booked' | 'moved' | 'cancelled' | 'reminder' | 'waitlist_offer';

const CHANNELS = `JOIN patients p ON p.id = a.patient_id LEFT JOIN users u ON u.id = p.user_id AND u.is_active
  CROSS JOIN (VALUES ('email'), ('sms')) AS c (channel)
  WHERE ${activeConsent('a.patient_id', 'notifications')} AND CASE c.channel WHEN 'email' THEN u.email ELSE p.phone END IS NOT NULL`;

/** Call inside the transaction of the event: the message exists only if the event was saved. */
export const notify = (db: Queryable, kind: MessageKind, appointmentId: string) => db.query(`
  INSERT INTO messages (hospital_id, patient_id, appointment_id, kind, channel, starts_at)
  SELECT a.hospital_id, a.patient_id, a.id, $2, c.channel, a.starts_at FROM appointments a ${CHANNELS} AND a.id = $1`, [appointmentId, kind]);

/** Reminders for the next 24 hours. Running this again creates nothing new. */
export async function queueReminders(db: Queryable): Promise<number> {
  const r = await db.query(`INSERT INTO messages (hospital_id, patient_id, appointment_id, kind, channel, starts_at, once_key)
    SELECT a.hospital_id, a.patient_id, a.id, 'reminder', c.channel, a.starts_at,
      concat_ws(':', 'reminder', a.id, extract(epoch FROM a.starts_at)::bigint, c.channel)
    FROM appointments a ${CHANNELS} AND a.status = 'booked'
      AND a.starts_at BETWEEN now() + interval '1 hour' AND now() + interval '24 hours'
      AND a.created_at < a.starts_at - interval '24 hours'  -- a late booking just had its confirmation
    ON CONFLICT (once_key) DO NOTHING`);
  return r.rowCount ?? 0;
}

/** No doctor, department or reason: other people may see the screen of a phone. */
export function messageText(kind: MessageKind, hospital: string, when: string, until?: string) {
  const lines: Record<MessageKind, [string, string]> = {
    booked: ['Your appointment is booked', `Your appointment at ${hospital} is on ${when}.`],
    moved: ['Your appointment has moved', `Your appointment at ${hospital} is now on ${when}.`],
    cancelled: ['Your appointment is cancelled', `Your appointment at ${hospital} on ${when} is cancelled.`],
    reminder: ['Your appointment is coming up', `Reminder: your appointment at ${hospital} is on ${when}.`],
    waitlist_offer: ['A time has become free', `A time is free at ${hospital} on ${when}. It is kept for you until ${until}.`],
  };
  const [subject, text] = lines[kind];
  return { subject, text: `${text} Log in to MediCore for details.` };
}

export async function sendMessage(pool: pg.Pool, partner: PartnerSettings, m: Row): Promise<Outcome> {
  const now = await one(pool, `SELECT a.status, a.starts_at, h.name AS hospital, h.time_zone, u.email, p.phone, w.offer_expires_at,
      ${activeConsent('a.patient_id', 'notifications')} AS consent
    FROM appointments a JOIN hospitals h ON h.id = a.hospital_id JOIN patients p ON p.id = a.patient_id
      LEFT JOIN users u ON u.id = p.user_id AND u.is_active LEFT JOIN waitlist_entries w ON w.appointment_id = a.id AND w.status = 'offered'
    WHERE a.id = $1`, [m.appointmentId]);
  // Things can change while a message waits, so everything is checked again just before sending.
  if (!now?.consent) return { status: 'skipped', note: 'no_consent' };
  const to = m.channel === 'email' ? now.email : now.phone;
  if (!to) return { status: 'skipped', note: 'no_address' };
  const expected = { cancelled: 'cancelled', waitlist_offer: 'held' }[m.kind as string] ?? 'booked';
  const late = m.kind === 'waitlist_offer' ? !now.offerExpiresAt || now.offerExpiresAt <= new Date() : now.startsAt <= new Date();
  if (now.status !== expected || late || +now.startsAt !== +m.startsAt) return { status: 'skipped', note: 'out_of_date' };

  const show = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: now.timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const { subject, text } = messageText(m.kind, now.hospital, show(now.startsAt), now.offerExpiresAt && show(now.offerExpiresAt));
  await callPartner(partner, 'POST', '/messages', { idempotencyKey: m.id, body: { channel: m.channel, to, ...(m.channel === 'email' && { subject }), text } });
  return { status: 'sent' };
}

export const deliverMessages = (pool: pg.Pool, logger: Logger, partner: PartnerSettings) =>
  deliverDue(pool, logger, 'messages', (m) => sendMessage(pool, partner, m));
