import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { hashPassword } from '../passwords.js';
import { withSecretFiles } from '../secrets.js';

/** Same name always gives the same id, so seeding twice changes nothing. */
export function seedId(name: string): string {
  const h = createHash('sha256').update(`medicore-seed:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const STAFF = [
  ['dr.asha', 'Dr Asha Demo', 'doctor', 'Cardiology'],
  ['dr.vikram', 'Dr Vikram Demo', 'doctor', 'General Medicine'],
  ['nurse.meera', 'Meera Demo', 'nurse', 'General Medicine'],
  ['reception.rohan', 'Rohan Demo', 'receptionist', null],
  ['lab.sara', 'Sara Demo', 'lab_technician', 'Laboratory'],
  ['billing.imran', 'Imran Demo', 'billing_officer', null],
  ['admin.leela', 'Leela Demo', 'administrator', null],
] as const;
const PATIENTS = [
  ['Test Patient One', '1985-04-12', 'female'],
  ['Test Patient Two', '1972-11-03', 'male'],
  ['Test Patient Three', '2001-07-25', 'female'],
] as const;

/** Entirely invented data. Two hospitals, so isolation can be tested. */
export async function seed(ownerUrl: string, demoPassword: string) {
  if (demoPassword.length < 12) throw new Error('DEMO_PASSWORD needs at least 12 characters');
  const passwordHash = await hashPassword(demoPassword);
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  const add = (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    return db.query(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT DO NOTHING`, Object.values(row));
  };
  try {
    await db.query('BEGIN');
    for (const [code, name] of [['BLR', 'MediCore Demo Bangalore'], ['PUN', 'MediCore Demo Pune']] as const) {
      const id = (s: string) => seedId(`${code}:${s}`);
      const hospital_id = id('hospital');
      const domain = `${code.toLowerCase()}.example.test`;
      await add('hospitals', { id: hospital_id, code, name });
      for (const dept of ['Cardiology', 'General Medicine', 'Laboratory']) {
        await add('departments', { id: id(dept), hospital_id, name: dept });
      }
      for (const [login, full_name, role, dept] of STAFF) {
        await add('users', { id: id(`user:${login}`), hospital_id, email: `${login}@${domain}` });
        await add('user_roles', { user_id: id(`user:${login}`), role });
        await add('staff', { id: id(login), hospital_id, user_id: id(`user:${login}`), full_name,
          department_id: dept && id(dept) });
        if (role === 'doctor') {
          for (let weekday = 1; weekday <= 5; weekday++) {
            await add('provider_schedules', { id: id(`${login}:day${weekday}`), hospital_id,
              provider_id: id(login), weekday, starts_local: '09:00', ends_local: '17:00' });
          }
        }
      }
      for (const [i, [full_name, date_of_birth, sex]] of PATIENTS.entries()) {
        const n = i + 1;
        const patient_id = id(`patient${n}`);
        await add('users', { id: id(`user:patient${n}`), hospital_id, email: `patient${n}@${domain}` });
        await add('user_roles', { user_id: id(`user:patient${n}`), role: 'patient' });
        await add('patients', { id: patient_id, hospital_id, user_id: id(`user:patient${n}`),
          mrn: `${code}-${String(n).padStart(4, '0')}`, full_name, date_of_birth, sex });
        await add('consents', { id: id(`consent${n}`), hospital_id, patient_id, scope: 'treatment',
          granted_at: '2026-01-01T00:00:00Z' });
      }

      // One finished visit with every kind of record attached.
      const patient_id = id('patient1');
      const provider_id = id('dr.asha');
      const encounter_id = id('encounter');
      await add('appointments', { id: id('appt'), hospital_id, patient_id, provider_id, status: 'completed',
        starts_at: '2026-12-01T10:00:00+05:30', ends_at: '2026-12-01T10:30:00+05:30', reason: 'Demo check-up' });
      await add('encounters', { id: encounter_id, hospital_id, patient_id, provider_id, appointment_id: id('appt'),
        status: 'completed', notes: 'Synthetic demo note.',
        started_at: '2026-12-01T10:02:00+05:30', ended_at: '2026-12-01T10:28:00+05:30' });
      await add('diagnoses', { id: id('dx'), hospital_id, encounter_id, patient_id, code: 'DEMO-01',
        description: 'Demo diagnosis', is_primary: true, recorded_by: provider_id });
      await add('prescriptions', { id: id('rx'), hospital_id, encounter_id, patient_id,
        prescribed_by: provider_id, status: 'active' });
      await add('prescription_items', { id: id('rx1'), prescription_id: id('rx'), medication: 'Demo Medicine A',
        dose: '1 tablet', frequency: 'once daily', duration_days: 5 });
      await add('lab_orders', { id: id('lab'), hospital_id, encounter_id, patient_id, ordered_by: provider_id,
        test_code: 'DEMO-GLU', test_name: 'Demo glucose', status: 'resulted',
        ordered_at: '2026-12-01T10:20:00+05:30', collected_at: '2026-12-01T10:40:00+05:30' });
      await add('lab_results', { id: id('labr'), hospital_id, lab_order_id: id('lab'), patient_id,
        value_numeric: 92, unit: 'mg/dL', reference_low: 70, reference_high: 100, recorded_by: id('lab.sara'),
        resulted_at: '2026-12-01T13:00:00+05:30' });
      await add('invoices', { id: id('inv'), hospital_id, patient_id, encounter_id, number: `${code}-INV-0001`,
        status: 'issued', issued_at: '2026-12-01T14:00:00+05:30' });
      await add('invoice_lines', { id: id('inv1'), invoice_id: id('inv'), description: 'Consultation',
        quantity: 1, unit_price_paise: 50_000 });
    }
    // Demo accounts only: they all end in .example.test.
    await db.query(`UPDATE users SET password_hash = $1 WHERE email LIKE '%.example.test'`, [passwordHash]);
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production');
  const { OWNER_DATABASE_URL, DEMO_PASSWORD } = withSecretFiles();
  if (!OWNER_DATABASE_URL || !DEMO_PASSWORD) throw new Error('Set OWNER_DATABASE_URL and DEMO_PASSWORD');
  await seed(OWNER_DATABASE_URL, DEMO_PASSWORD);
  console.log('Demo data is ready');
}
