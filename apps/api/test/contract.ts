// Compares every answer that any test receives with the documentation. A difference makes that request fail.
import type { Observed } from '../src/http.js';
import { ERRORS, type ErrorCode } from '../src/errors.js';
import { bodyOf, docOf, errorsOf, statusOf } from '../src/docs/openapi.js';

const wrong = (s: Observed, why: string) => {
  const text = `Documentation does not match ${s.endpoint.method.toUpperCase()} ${s.endpoint.path} (${s.status}): ${why}`;
  console.error(text);
  return new Error(text);
};
export function contract(s: Observed) {
  const doc = docOf(s.endpoint);
  if (!doc) throw wrong(s, 'not documented');
  if (s.error) {
    if (!errorsOf(s.endpoint).includes(s.error as ErrorCode)) throw wrong(s, `error ${s.error} is not listed`);
    if (ERRORS[s.error as ErrorCode][0] !== s.status) throw wrong(s, `error ${s.error} should have status ${ERRORS[s.error as ErrorCode][0]}`);
    return;
  }
  if (s.status !== statusOf(s.endpoint, doc)) throw wrong(s, `expected ${statusOf(s.endpoint, doc)}`);
  if (s.endpoint.path.startsWith('/reports/')) return; // tests use a stand-in for the report service; the end-to-end test checks the real one
  const body = bodyOf(s.endpoint, doc);
  if (!body) { if (s.body !== null) throw wrong(s, 'expected no content'); return; }
  const r = body.safeParse(JSON.parse(JSON.stringify(s.body)));
  if (!r.success) throw wrong(s, r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
}
