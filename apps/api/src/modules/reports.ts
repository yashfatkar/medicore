// Operational reports. The API chooses who may ask and which columns leave the database.
// The Python service calculates. No patient name, number or contact detail is sent to it.
import { z } from 'zod';
import type { Analytics } from '../analytics.js';
import type { Me } from '../access.js';
import { one, rows, type Queryable } from '../db.js';
import { AppError } from '../errors.js';
import { ok, type Route } from '../http.js';

const MAX_DAYS = 92;
const MAX_ROWS = 50_000;
const roles = ['administrator'] as const;
const period = z.object({ from: z.iso.date(), to: z.iso.date() }).superRefine((q, ctx) => {
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 + 1;
  if (days < 1) ctx.addIssue({ code: 'custom', path: ['to'], message: 'Must not be before the first day' });
  if (days > MAX_DAYS) ctx.addIssue({ code: 'custom', path: ['to'], message: `Choose at most ${MAX_DAYS} days` });
});
type Period = z.output<typeof period>;

export function reportRoutes(route: Route, analytics: Analytics) {
  /** Whole local days of the hospital, as exact moments. */
  const bounds = async (db: Queryable, me: Me, q: Period) => (await one(db, `SELECT time_zone, $2::date::timestamp AT TIME ZONE time_zone AS starts,
    ($3::date + 1)::timestamp AT TIME ZONE time_zone AS ends FROM hospitals WHERE id = $1`, [me.hospitalId, q.from, q.to]))!;
  const limited = (list: unknown[]) => {
    if (list.length > MAX_ROWS) throw new AppError(422, 'PERIOD_TOO_LARGE', 'There are too many records. Choose a shorter period');
    return list;
  };
  const send = async (path: string, body: object, requestId: string, q: Period) => ok(await analytics.post(path, body, requestId), { metadata: q });

  route('get', '/reports/utilization', { action: 'report.utilization', roles: [...roles], query: period }, async ({ db, me, query, res }) => {
    const b = await bounds(db, me, query);
    const doctors = await rows(db, `SELECT s.full_name AS name,
        (SELECT coalesce(json_agg(json_build_object('weekday', w.weekday, 'starts', w.starts_local, 'ends', w.ends_local)), '[]')
          FROM provider_schedules w WHERE w.provider_id = s.id) AS hours,
        (SELECT coalesce(json_agg(json_build_object('startsAt', o.starts_at, 'endsAt', o.ends_at)), '[]')
          FROM provider_time_off o WHERE o.provider_id = s.id AND o.starts_at < $3 AND o.ends_at > $2) AS leave,
        (SELECT coalesce(json_agg(json_build_object('startsAt', a.starts_at, 'endsAt', a.ends_at, 'status', a.status)), '[]')
          FROM appointments a WHERE a.provider_id = s.id AND a.hospital_id = $1 AND a.starts_at >= $2 AND a.starts_at < $3) AS appointments
      FROM staff s JOIN user_roles r ON r.user_id = s.user_id AND r.role = 'doctor'
      WHERE s.hospital_id = $1 ORDER BY s.full_name, s.id`, [me.hospitalId, b.starts, b.ends]);
    limited(doctors.flatMap((d) => d.appointments));
    return send('/v1/reports/utilization', { firstDay: query.from, lastDay: query.to, timeZone: b.timeZone, doctors }, res.locals.requestId, query);
  });

  route('get', '/reports/wait-times', { action: 'report.wait_times', roles: [...roles], query: period }, async ({ db, me, query, res }) => {
    const b = await bounds(db, me, query);
    const visits = limited(await rows(db, `SELECT s.full_name AS "group", a.checked_in_at, e.started_at AS seen_at
      FROM encounters e JOIN appointments a ON a.id = e.appointment_id JOIN staff s ON s.id = e.provider_id
      WHERE e.hospital_id = $1 AND e.started_at >= $2 AND e.started_at < $3 AND e.status <> 'cancelled' LIMIT $4`,
    [me.hospitalId, b.starts, b.ends, MAX_ROWS + 1]));
    return send('/v1/reports/wait-times', { visits }, res.locals.requestId, query);
  });

  route('get', '/reports/lab-turnaround', { action: 'report.lab_turnaround', roles: [...roles], query: period }, async ({ db, me, query, res }) => {
    const b = await bounds(db, me, query);
    // The first result counts. A later correction must not make the lab look slower.
    const orders = limited(await rows(db, `SELECT o.test_name AS test, o.ordered_at, o.collected_at,
        (SELECT l.resulted_at FROM lab_results l WHERE l.lab_order_id = o.id AND l.corrects_id IS NULL) AS resulted_at
      FROM lab_orders o WHERE o.hospital_id = $1 AND o.ordered_at >= $2 AND o.ordered_at < $3 AND o.status <> 'cancelled' LIMIT $4`,
    [me.hospitalId, b.starts, b.ends, MAX_ROWS + 1]));
    return send('/v1/reports/lab-turnaround', { orders }, res.locals.requestId, query);
  });

  route('get', '/reports/population', { action: 'report.population', roles: [...roles], query: period }, async ({ db, me, query, res }) => {
    const b = await bounds(db, me, query);
    const people = limited(await rows(db, `SELECT extract(year FROM age($4::date, p.date_of_birth))::int AS age, p.sex
      FROM patients p WHERE p.hospital_id = $1 AND EXISTS (SELECT 1 FROM encounters e
        WHERE e.patient_id = p.id AND e.started_at >= $2 AND e.started_at < $3 AND e.status <> 'cancelled') LIMIT $5`,
    [me.hospitalId, b.starts, b.ends, query.to, MAX_ROWS + 1]));
    return send('/v1/reports/population', { people }, res.locals.requestId, query);
  });

  route('post', '/reports/file-check/:kind', {
    action: 'report.file_check', roles: [...roles, 'lab_technician'], params: z.object({ kind: z.enum(['labs', 'appointments']) }),
    body: z.custom<Buffer>((v) => Buffer.isBuffer(v) && v.length > 0, 'Send a CSV file that is not empty'),
  }, async ({ params, body, res }) => {
    const data = await analytics.post(`/v1/files/${params.kind}/check`, body, res.locals.requestId) as { dataQuality: object };
    return ok(data, { metadata: { kind: params.kind, ...data.dataQuality } });
  });
}
