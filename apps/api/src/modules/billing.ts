import { z } from 'zod';
import { requirePatientAccess, type Me } from '../access.js';
import { nextNumber, one, rows, type Queryable } from '../db.js';
import { AppError, conflict, Denied, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Route } from '../http.js';

const INVOICE = `SELECT i.id, i.patient_id, i.encounter_id, i.number, i.status, i.currency, i.issued_at, i.created_at,
    (SELECT coalesce(json_agg(json_build_object('description', l.description, 'quantity', l.quantity,
      'unitPricePaise', l.unit_price_paise, 'totalPaise', l.total_paise) ORDER BY l.id), '[]') FROM invoice_lines l WHERE l.invoice_id = i.id) AS lines,
    (SELECT coalesce(sum(l.total_paise), 0)::bigint FROM invoice_lines l WHERE l.invoice_id = i.id) AS total_paise,
    (SELECT coalesce(sum(y.amount_paise), 0)::bigint FROM payments y WHERE y.invoice_id = i.id) AS paid_paise
  FROM invoices i`;

export function billingRoutes(route: Route) {
  async function lockInvoice(db: Queryable, me: Me, id: string) {
    const locked = await one(db, 'SELECT id FROM invoices WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
    if (!locked) throw notFound();
    const invoice = (await one(db, `${INVOICE} WHERE i.id = $1`, [id]))!;
    await requirePatientAccess(db, me, invoice.patientId, 'billing');
    return invoice;
  }

  route('post', '/invoices', {
    action: 'invoice.create', roles: ['billing_officer'], idempotent: true,
    body: z.strictObject({
      patientId: z.uuid(), encounterId: z.uuid().optional(),
      lines: z.array(z.strictObject({
        description: z.string().trim().min(1).max(200), quantity: z.number().int().min(1).max(1000),
        unitPricePaise: z.number().int().min(0).max(1_000_000_000),
      })).min(1).max(100),
    }),
  }, async ({ db, me, body }) => {
    await requirePatientAccess(db, me, body.patientId, 'billing');
    const i = await one(db, `INSERT INTO invoices (hospital_id, patient_id, encounter_id, number) VALUES ($1, $2, $3, $4) RETURNING id`,
      [me.hospitalId, body.patientId, body.encounterId ?? null, await nextNumber(db, me.hospitalId, 'invoice')]);
    for (const l of body.lines) {
      await db.query('INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price_paise) VALUES ($1, $2, $3, $4)',
        [i!.id, l.description, l.quantity, l.unitPricePaise]);
    }
    return created(await one(db, `${INVOICE} WHERE i.id = $1`, [i!.id]), { entityId: i!.id, patientId: body.patientId });
  });

  route('get', '/invoices/:id', { action: 'invoice.read', roles: ['patient', 'billing_officer'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const i = await one(db, `${INVOICE} WHERE i.id = $1 AND i.hospital_id = $2`, [id, me.hospitalId]);
      if (!i) throw notFound();
      await requirePatientAccess(db, me, i.patientId, 'billing');
      if (i.status === 'draft' && !me.roles.includes('billing_officer')) {
        throw new Denied(404, 'NOT_FOUND', 'Record not found', 'draft_invoice', { entityId: id, patientId: i.patientId });
      }
      return ok(i, { entityId: id, patientId: i.patientId });
    });

  route('get', '/patients/:id/invoices', { action: 'invoice.list', roles: ['patient', 'billing_officer'], params: idParam, query: z.object(pageQuery) },
    async ({ db, me, params: { id }, query }) => {
      await requirePatientAccess(db, me, id, 'billing');
      return paged(await rows(db, `${INVOICE} WHERE i.patient_id = $1 AND ($2::boolean OR i.status <> 'draft')
        ORDER BY i.created_at DESC, i.id LIMIT $3 OFFSET $4`, [id, me.roles.includes('billing_officer'), ...limits(query)]), query, { patientId: id });
    });

  route('post', '/invoices/:id/issue', { action: 'invoice.issue', roles: ['billing_officer'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const i = await lockInvoice(db, me, id);
      if (i.status !== 'draft') throw conflict('INVALID_TRANSITION', `Cannot issue a ${i.status} invoice`);
      if (i.totalPaise === 0) throw new AppError(422, 'EMPTY_INVOICE', 'The invoice total is zero');
      await db.query(`UPDATE invoices SET status = 'issued', issued_at = now() WHERE id = $1`, [id]);
      return ok(await one(db, `${INVOICE} WHERE i.id = $1`, [id]), { entityId: id, patientId: i.patientId });
    });

  // Simulated payment: records an amount, never card or bank details.
  route('post', '/invoices/:id/payments', {
    action: 'payment.create', roles: ['billing_officer'], params: idParam, idempotent: true,
    body: z.strictObject({ amountPaise: z.number().int().min(1).max(100_000_000_000), reference: z.string().trim().min(3).max(100) }),
  }, async ({ db, me, params: { id }, body }) => {
    const i = await lockInvoice(db, me, id); // the lock makes two payments wait for each other
    if (i.status !== 'issued') throw conflict('INVALID_TRANSITION', `Cannot pay a ${i.status} invoice`);
    const due = i.totalPaise - i.paidPaise;
    if (body.amountPaise > due) throw new AppError(422, 'OVERPAYMENT', `Only ${due} paise is due`);
    const y = await one(db, 'INSERT INTO payments (hospital_id, invoice_id, amount_paise, reference) VALUES ($1, $2, $3, $4) RETURNING id',
      [me.hospitalId, id, body.amountPaise, body.reference]);
    if (body.amountPaise === due) await db.query(`UPDATE invoices SET status = 'paid' WHERE id = $1`, [id]);
    return created(await one(db, `${INVOICE} WHERE i.id = $1`, [id]), { entityId: y!.id, patientId: i.patientId });
  });
}
