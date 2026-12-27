// Adds 60 days of invented past visits to the Bangalore demo hospital, so that reports have something to show.
import pg from 'pg';
import { seedId } from './seed.js';
import { withSecretFiles } from '../secrets.js';

if (process.env.NODE_ENV === 'production') throw new Error('Refusing to add demo data in production');
if (!withSecretFiles().OWNER_DATABASE_URL) throw new Error('Set OWNER_DATABASE_URL');

const id = (s: string) => seedId(`BLR:${s}`);
const hospital = id('hospital');
/** A steady "random" number from 0 to 1: the same name always gives the same number. */
const chance = (name: string) => parseInt(seedId(name).slice(0, 8), 16) / 0xffffffff;
const between = (name: string, low: number, high: number) => low + chance(name) * (high - low);
const TESTS = [['GLU', 'Glucose', 'mg/dL', 75, 130, 70, 100, 3], ['HGB', 'Haemoglobin', 'g/dL', 11, 16, 12, 16, 6], ['CRE', 'Creatinine', 'mg/dL', 0.6, 1.4, 0.7, 1.3, 9]] as const;

const db = new pg.Client({ connectionString: withSecretFiles().OWNER_DATABASE_URL });
await db.connect();
const add = async (table: string, row: Record<string, unknown>) => {
  const cols = Object.keys(row);
  const r = await db.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT DO NOTHING`, Object.values(row));
  return r.rowCount === 1;
};
let visits = 0;
try {
  await db.query('BEGIN');
  if (!(await db.query('SELECT 1 FROM hospitals WHERE id = $1', [hospital])).rowCount) throw new Error('Run the normal seed first');
  for (let n = 1; n <= 60; n++) {
    const key = `history-patient-${n}`;
    const year = 1940 + Math.floor(between(`${key}:year`, 0, 78));
    await add('patients', { id: id(key), hospital_id: hospital, mrn: `BLR-H${String(n).padStart(4, '0')}`, full_name: `Synthetic Patient ${String(n).padStart(3, '0')}`,
      date_of_birth: `${year}-06-15`, sex: chance(`${key}:sex`) < 0.52 ? 'female' : 'male' });
    await add('consents', { id: id(`${key}:consent`), hospital_id: hospital, patient_id: id(key), scope: 'treatment', granted_at: '2026-01-01T00:00:00Z' });
  }
  const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10); // Bangalore
  for (let back = 60; back >= 1; back--) {
    const date = new Date(Date.parse(today) - back * 86_400_000);
    if ([0, 6].includes(date.getUTCDay())) continue;
    const d = date.toISOString().slice(0, 10);
    for (const [doctor, busy, slow] of [['dr.asha', 0.78, 1.5], ['dr.vikram', 0.55, 1]] as const) {
      for (let slot = 0; slot < 16; slot++) {
        const key = `history:${d}:${doctor}:${slot}`;
        if (chance(`${key}:used`) > busy) continue;
        const start = Date.parse(`${d}T09:00:00+05:30`) + slot * 1_800_000;
        const at = (minutes: number) => new Date(start + minutes * 60_000);
        const luck = chance(`${key}:end`);
        const status = luck < 0.08 ? 'no_show' : luck < 0.16 ? 'cancelled' : 'completed';
        const arrived = -between(`${key}:early`, 0, 15);
        const seen = arrived + between(`${key}:wait`, 2, 24) * slow;
        const patient = id(`history-patient-${1 + Math.floor(chance(`${key}:who`) * 59.99)}`);
        const common = { hospital_id: hospital, patient_id: patient };
        if (!await add('appointments', { id: id(key), ...common, provider_id: id(doctor), starts_at: at(0), ends_at: at(30), status, reason: 'Demo history',
          checked_in_at: status === 'completed' ? at(arrived) : null }) || status !== 'completed') continue;
        await add('encounters', { id: id(`${key}:visit`), ...common, provider_id: id(doctor), appointment_id: id(key), status: 'completed', notes: 'Synthetic demo note.', started_at: at(seen), ended_at: at(seen + 18) });
        visits++;
        if (chance(`${key}:lab`) > 0.4) continue;
        const [code, name, unit, low, high, refLow, refHigh, hours] = TESTS[Math.floor(chance(`${key}:test`) * 2.99)]!;
        const ordered = seen + 10, collected = ordered + between(`${key}:collect`, 10, 90), done = collected + between(`${key}:lab-time`, 0.5, 2) * hours * 60;
        const open = start + done * 60_000 > Date.now();
        await add('lab_orders', { id: id(`${key}:order`), ...common, encounter_id: id(`${key}:visit`), ordered_by: id(doctor), test_code: code, test_name: name,
          status: open ? 'collected' : 'resulted', ordered_at: at(ordered), collected_at: at(collected) });
        if (!open) await add('lab_results', { id: id(`${key}:result`), ...common, lab_order_id: id(`${key}:order`), value_numeric: between(`${key}:value`, low, high).toFixed(1), unit,
          reference_low: refLow, reference_high: refHigh, recorded_by: id('lab.sara'), resulted_at: at(done) });
      }
    }
  }
  await db.query('COMMIT');
  console.log(visits ? `Added ${visits} past visits` : 'The demo history is already there');
} catch (err) {
  await db.query('ROLLBACK');
  throw err;
} finally { await db.end(); }
