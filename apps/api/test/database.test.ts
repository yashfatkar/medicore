import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { seed, seedId } from '../src/db/seed.js';
import { appPassword, appUrl, DEMO_PASSWORD, ownerUrl, rebuildDatabase } from './setup.js';

const blr = (s: string) => seedId(`BLR:${s}`);
const pun = (s: string) => seedId(`PUN:${s}`);
const H = blr('hospital');
let owner: pg.Pool;
let app: pg.Pool; // the restricted login the API uses

const book = (start: string, end: string, o: { provider?: string; patient?: string; status?: string } = {}) =>
  app.query(`INSERT INTO appointments (hospital_id, patient_id, provider_id, starts_at, ends_at, status)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
  [H, o.patient ?? blr('patient1'), o.provider ?? blr('dr.asha'), start, end, o.status ?? 'booked']);

beforeAll(async () => {
  await rebuildDatabase();
  owner = new pg.Pool({ connectionString: ownerUrl });
  app = new pg.Pool({ connectionString: appUrl, max: 20 });
});
afterAll(async () => { await app?.end(); await owner?.end(); });

describe('migrations and seed', () => {
  it('can be repeated without changing anything', async () => {
    const count = async () => (await owner.query('SELECT count(*)::int n FROM appointments')).rows[0].n;
    const before = await count();
    expect(await migrate({ ownerUrl, appPassword })).toEqual([]);
    await seed(ownerUrl, DEMO_PASSWORD);
    expect(await count()).toBe(before);
  });

  it('refuses an edited migration and rolls back a broken one', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mig-'));
    await cp(path.resolve('migrations'), dir, { recursive: true });
    await writeFile(path.join(dir, '999_broken.sql'), 'CREATE TABLE half_done (id int); SELECT nope;');
    await expect(migrate({ ownerUrl, appPassword, dir })).rejects.toThrow(/999_broken/);
    expect((await owner.query(`SELECT to_regclass('half_done') t`)).rows[0].t).toBeNull();
    await writeFile(path.join(dir, '001_foundation.sql'), '-- edited');
    await expect(migrate({ ownerUrl, appPassword, dir })).rejects.toThrow(/edited after it was applied/);
  });
});

describe('appointments', () => {
  it('rejects overlap, allows back-to-back and other doctors', async () => {
    await book('2027-01-04T10:00+05:30', '2027-01-04T10:30+05:30');
    await expect(book('2027-01-04T10:15+05:30', '2027-01-04T10:45+05:30', { patient: blr('patient2') }))
      .rejects.toMatchObject({ code: '23P01', constraint: 'appointments_no_provider_overlap' });
    await book('2027-01-04T10:30+05:30', '2027-01-04T11:00+05:30');
    await book('2027-01-04T10:15+05:30', '2027-01-04T10:45+05:30', { provider: blr('dr.vikram'), patient: blr('patient2') });
  });

  it('lets exactly one of 20 simultaneous bookings win', async () => {
    const tries = await Promise.allSettled(Array.from({ length: 20 }, () =>
      book('2027-01-05T10:00+05:30', '2027-01-05T10:30+05:30')));
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    // PostgreSQL may report a loser as an overlap or as a deadlock; both are safe.
    for (const t of tries) if (t.status === 'rejected') expect(['23P01', '40P01']).toContain(t.reason.code);
  });

  it('frees the slot after cancellation, and never brings a cancelled appointment back', async () => {
    const first = (await book('2027-01-06T10:00+05:30', '2027-01-06T10:30+05:30')).rows[0].id;
    await app.query(`UPDATE appointments SET status = 'cancelled' WHERE id = $1`, [first]);
    await book('2027-01-06T10:00+05:30', '2027-01-06T10:30+05:30', { patient: blr('patient2') });
    await expect(app.query(`UPDATE appointments SET status = 'booked' WHERE id = $1`, [first]))
      .rejects.toMatchObject({ code: '23514', constraint: 'allowed_transitions' });
  });

  it('does not let one patient be with two doctors at once', async () => {
    await book('2027-01-11T10:00+05:30', '2027-01-11T10:30+05:30');
    await expect(book('2027-01-11T10:15+05:30', '2027-01-11T10:45+05:30', { provider: blr('dr.vikram') }))
      .rejects.toMatchObject({ code: '23P01', constraint: 'appointments_no_patient_overlap' });
  });

  it('refuses skipped steps in every workflow, even from the owner', async () => {
    const id = (await book('2027-01-12T10:00+05:30', '2027-01-12T10:30+05:30')).rows[0].id;
    for (const [table, row, to] of [['appointments', id, 'completed'], ['encounters', blr('encounter'), 'open'],
      ['prescriptions', blr('rx'), 'draft'], ['lab_orders', blr('lab'), 'ordered']]) {
      await expect(owner.query(`UPDATE ${table} SET status = $2 WHERE id = $1`, [row, to]), table)
        .rejects.toMatchObject({ constraint: 'allowed_transitions' });
    }
  });

  it('rejects an appointment that ends before it starts', async () => {
    await expect(book('2027-01-07T11:00+05:30', '2027-01-07T10:00+05:30')).rejects.toMatchObject({ code: '23514' });
  });
});

describe('record isolation', () => {
  it('cannot link a patient of another hospital', async () => {
    await expect(book('2027-01-08T10:00+05:30', '2027-01-08T10:30+05:30', { patient: pun('patient1') }))
      .rejects.toMatchObject({ code: '23503' });
  });

  it('cannot attach a lab result to the wrong patient', async () => {
    const order = (await app.query(`INSERT INTO lab_orders
      (hospital_id, encounter_id, patient_id, ordered_by, test_code, test_name)
      VALUES ($1, $2, $3, $4, 'T', 'Test') RETURNING id`,
    [H, blr('encounter'), blr('patient1'), blr('dr.asha')])).rows[0].id;
    const result = (patient: string, unit: string | null) => app.query(`INSERT INTO lab_results
      (hospital_id, lab_order_id, patient_id, value_numeric, unit, recorded_by) VALUES ($1, $2, $3, 5, $4, $5)`,
    [H, order, patient, unit, blr('lab.sara')]);
    await expect(result(blr('patient2'), 'mg/dL')).rejects.toMatchObject({ code: '23503' });
    await expect(result(blr('patient1'), null)).rejects.toMatchObject({ code: '23514' }); // number without unit
    await result(blr('patient1'), 'mg/dL');
    await expect(result(blr('patient1'), 'mg/dL')).rejects.toMatchObject({ code: '23505' }); // second original
  });

  it('allows one active consent per scope and keeps history', async () => {
    const grant = () => app.query(`INSERT INTO consents (hospital_id, patient_id, scope)
      VALUES ($1, $2, 'data_sharing')`, [H, blr('patient1')]);
    await grant();
    await expect(grant()).rejects.toMatchObject({ code: '23505' });
    await app.query(`UPDATE consents SET revoked_at = now() WHERE patient_id = $1 AND scope = 'data_sharing'`, [blr('patient1')]);
    await grant();
  });
});

describe('audit log and database permissions', () => {
  it('accepts new entries but no edits, even from the owner', async () => {
    await app.query(`INSERT INTO audit_logs (hospital_id, action, entity_type, outcome)
      VALUES ($1, 'patient.read', 'patient', 'denied')`, [H]);
    await expect(app.query(`UPDATE audit_logs SET outcome = 'allowed'`)).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('DELETE FROM audit_logs')).rejects.toMatchObject({ code: '42501' });
    for (const sql of [`UPDATE audit_logs SET outcome = 'allowed'`, 'DELETE FROM audit_logs', 'TRUNCATE audit_logs']) {
      await expect(owner.query(sql)).rejects.toThrow(/append-only/);
    }
  });

  it('stops the API login changing tables or deleting patients', async () => {
    await expect(app.query('DROP TABLE patients')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('CREATE TABLE sneaky (id int)')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('DELETE FROM patients')).rejects.toMatchObject({ code: '42501' });
  });
});
