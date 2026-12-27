// Questions to the database that must all have the answer 0. The rules of the tables should make anything else impossible;
// this proves it, after an incident, after a restore, and every hour.
import { rows, type Queryable } from '../db.js';

const CHECKS: Record<string, string> = {
  overlapping_appointments: `SELECT count(*) FROM appointments a JOIN appointments b ON b.provider_id = a.provider_id AND b.id > a.id
    AND tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at) WHERE a.status NOT IN ('cancelled', 'no_show') AND b.status NOT IN ('cancelled', 'no_show')`,
  lab_results_of_wrong_patient: `SELECT count(*) FROM lab_orders o JOIN encounters e ON e.id = o.encounter_id WHERE o.patient_id <> e.patient_id`,
  lab_results_without_order: `SELECT count(*) FROM lab_results r LEFT JOIN lab_orders o ON o.id = r.lab_order_id WHERE o.id IS NULL`,
  prescriptions_of_wrong_patient: `SELECT count(*) FROM prescriptions p JOIN encounters e ON e.id = p.encounter_id WHERE p.patient_id <> e.patient_id`,
  invoices_paid_too_much: `SELECT count(*) FROM invoices i WHERE (SELECT coalesce(sum(amount_paise), 0) FROM payments WHERE invoice_id = i.id) > (SELECT coalesce(sum(quantity * unit_price_paise), 0) FROM invoice_lines WHERE invoice_id = i.id)`,
  agent_actions_without_approval: `SELECT count(*) FROM agent_runs WHERE status IN ('done', 'undone') AND (approved_by IS DISTINCT FROM user_id OR approved_at IS NULL)`,
};
export async function checkIntegrity(db: Queryable): Promise<{ check: string; problems: number }[]> {
  const sql = Object.entries(CHECKS).map(([name, q]) => `SELECT '${name}' AS check, (${q})::int AS problems`).join(' UNION ALL ');
  return (await rows(db, sql)) as { check: string; problems: number }[];
}
