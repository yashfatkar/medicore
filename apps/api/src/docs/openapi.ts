// Writes the OpenAPI document from the same rules that check the requests.
import { z } from 'zod';
import { credentials } from '../auth.js';
import { ERRORS, type ErrorCode } from '../errors.js';
import type { Endpoint } from '../http.js';
import { report } from '../webhooks.js';
import { CONTRACT, type Doc } from './contract.js';
import * as shapes from './shapes.js';

export const VERSION = '1.0.0';
type Json = Record<string, any>;
const ref = (id: string) => `#/components/schemas/${id}`;
/** Removes technical keys, and the long patterns that only repeat the format. */
const strip = ({ $schema: _s, $id: _i, ...rest }: Json): Json => JSON.parse(JSON.stringify(rest), (_k, v) => { if (v?.format && typeof v.pattern === 'string') delete v.pattern; return v; });
const input = (s: z.ZodType) => strip(z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Json);
/** Named shapes and all bodies are translated together, so that bodies point to the named shapes. */
function translate(bodies: Record<string, z.ZodType>) {
  const all = z.registry<{ id: string }>();
  for (const shape of Object.values(shapes)) { const meta = shape instanceof z.ZodType ? shapes.names.get(shape) : undefined; if (meta) all.add(shape as z.ZodType, meta); }
  for (const shape of shapes.inner) all.add(shape, shapes.names.get(shape)!);
  for (const [key, body] of Object.entries(bodies)) all.add(body, { id: `body ${key}` });
  const { schemas } = z.toJSONSchema(all, { uri: ref, io: 'output' }) as unknown as { schemas: Record<string, Json> };
  const list = Object.entries(schemas).map(([k, v]) => [k, strip(v)] as const);
  return { body: (key: string) => list.find(([k]) => k === `body ${key}`)![1], named: Object.fromEntries(list.filter(([k]) => !k.startsWith('body ')).sort(([a], [b]) => a.localeCompare(b))) };
}

export const docOf = (e: Pick<Endpoint, 'method' | 'path'>): Doc | undefined => CONTRACT[`${e.method} ${e.path}`];
/** Common errors come from the rules of the endpoint, special ones from the contract. */
export function errorsOf(e: Endpoint): ErrorCode[] {
  const { spec } = e, list: ErrorCode[] = ['UNAUTHENTICATED', 'TEMPORARILY_UNAVAILABLE'];
  if (spec.params || spec.query || spec.body) list.push('VALIDATION_ERROR');
  if (spec.roles !== 'any') list.push('FORBIDDEN');
  if (e.path.includes('/:id')) list.push('NOT_FOUND');
  if (spec.idempotent) list.push('IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_REUSED');
  return [...new Set([...list, ...(docOf(e)?.errors ?? [])])];
}
export const statusOf = (e: Endpoint, d: Doc) => (d.answer === null ? 204 : d.created ? 201 : 200);
/** The complete body of a successful answer. Streams send one of these on each line. */
export function bodyOf(e: Endpoint, d: Doc): z.ZodType | null {
  if (!d.answer) return null;
  if (e.streams) return d.answer;
  return z.strictObject({ data: d.list ? z.array(d.answer) : d.answer, ...(d.paged && { page: shapes.Page }), ...d.extra });
}

function responses(codes: ErrorCode[], good: Json) {
  const out: Json = { ...good };
  for (const code of codes) {
    const status = String(ERRORS[code][0]);
    out[status] ??= { description: '', content: { 'application/json': { schema: { $ref: ref('Problem') }, examples: {} } } };
    out[status].description += `${out[status].description && '\n'}- \`${code}\`: ${ERRORS[code][1]}`;
    out[status].content['application/json'].examples[code] = { $ref: `#/components/examples/${code}` };
  }
  return out;
}
const json = (schema: Json, example?: object) => ({ 'application/json': { schema, ...(example && { example }) } });

export function createOpenApi(endpoints: Endpoint[]): Json {
  const paths: Json = {}, bodies: Record<string, z.ZodType> = { token: z.strictObject({ data: shapes.Token }) };
  for (const e of endpoints) { const d = docOf(e), b = d && bodyOf(e, d); if (b) bodies[`${e.method} ${e.path}`] = e.streams ? z.union([b]) : b; }
  const shape = translate(bodies);
  const open = { security: [] };
  const token = { description: 'Success. Also sets the refresh token as an HttpOnly cookie', content: json(shape.body('token')) };
  paths['/auth/login'] = { post: { ...open, tags: ['Login'], operationId: 'login', summary: 'Log in', description: 'At most 10 failed attempts in 15 minutes for each email and address.', requestBody: { required: true, content: json(input(credentials), { email: 'patient1@blr.example.test', password: 'your DEMO_PASSWORD' }) }, responses: responses(['VALIDATION_ERROR', 'INVALID_CREDENTIALS', 'TOO_MANY_ATTEMPTS'], { 200: token }) } };
  paths['/auth/refresh'] = { post: { ...open, tags: ['Login'], operationId: 'refresh', summary: 'Get a new access token', description: 'Uses the cookie. Each refresh token works once; using one twice ends the session.', responses: responses(['UNAUTHENTICATED'], { 200: token }) } };
  for (const e of endpoints) {
    const d = docOf(e);
    if (!d) throw new Error(`Not documented: ${e.method} ${e.path}`);
    const fields = (s: z.ZodType | undefined, where: 'path' | 'query') => {
      const j = s ? input(s) : {};
      return Object.entries((j.properties ?? {}) as Json).map(([name, schema]) => ({ name, in: where, required: where === 'path' || (j.required ?? []).includes(name), schema }));
    };
    const roles = e.spec.roles === 'any' ? 'Every logged-in person' : e.spec.roles.join(', '), body = bodyOf(e, d), csv = e.path.startsWith('/reports/file-check');
    const good = body ? { description: e.streams ? 'One JSON object on each line, as soon as it is ready' : 'Success', content: e.streams ? { 'application/x-ndjson': { schema: shape.body(`${e.method} ${e.path}`) } } : json(shape.body(`${e.method} ${e.path}`)) } : { description: 'Done. No content' };
    (paths[e.path.replace(/:(\w+)/g, '{$1}')] ??= {})[e.method] = {
      operationId: `${e.method}${e.path.replace(/:/g, 'by-').replace(/[/-]+(\w)/g, (_, c: string) => c.toUpperCase())}`, tags: [d.tag], summary: d.summary,
      description: [d.more, `**Who:** ${roles}`, `**Audit entry:** \`${e.spec.action}\``].filter(Boolean).join('\n\n'), 'x-roles': e.spec.roles === 'any' ? ['any'] : [...e.spec.roles],
      parameters: [...fields(e.spec.params, 'path'), ...fields(e.spec.query, 'query'),
        ...(e.spec.idempotent ? [{ name: 'Idempotency-Key', in: 'header', required: true, description: 'Choose a new one for each intention. The same key and content returns the first answer and does nothing twice', schema: { type: 'string', pattern: '^[\\w-]{8,200}$' } }] : [])],
      ...(e.spec.body && { requestBody: { required: true, content: csv ? { 'text/csv': { schema: { type: 'string' } } } : json(input(e.spec.body), d.example) } }),
      responses: responses(errorsOf(e), { [statusOf(e, d)]: good }),
    };
  }
  paths['/webhooks/messages'] = { post: { ...open, tags: ['Messages'], operationId: 'deliveryReport', summary: 'Delivery report of the message provider', description: 'Signed with HMAC-SHA256 over `<time>.<body>`. Reports older than 5 minutes are refused.',
    parameters: [{ name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' }, example: 't=1800000000,v1=<64 hex characters>' }], requestBody: { required: true, content: json(input(report)) }, responses: responses(['VALIDATION_ERROR', 'BAD_SIGNATURE'], { 204: { description: 'Done. No content' } }) } };
  paths['/mcp'] = { post: { tags: ['Appointment helper'], operationId: 'mcp', summary: 'MCP for other AI programs', description: 'Model Context Protocol, Streamable HTTP without sessions (JSON-RPC 2.0). `tools/list` shows the tools of your role; `docs/agent-tools.json` has all of them. Tools that change something only create a proposal.\n\n**Who:** Every logged-in person, with the tools of the role',
    requestBody: { required: true, content: json({ type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { const: '2.0' }, id: { type: ['integer', 'string'] }, method: { type: 'string' }, params: { type: 'object' } } }, { jsonrpc: '2.0', id: 1, method: 'tools/list' }) },
    responses: responses(['UNAUTHENTICATED'], { 200: { description: 'JSON-RPC answer', content: json({ type: 'object' }) } }) } };

  return {
    openapi: '3.1.0',
    info: { title: 'MediCore API', version: VERSION, description: [
      'Training system. **All patients and records are invented.**',
      '## Start\n1. Send `POST /auth/login`.\n2. Send the `accessToken` as `Authorization: Bearer …` with every other request.\n3. It is valid for a few minutes. `POST /auth/refresh` returns a new one.',
      '## Rules\n- Success is `{ "data": … }`. Lists add `page` and accept `page` and `pageSize` (at most 100).\n- Errors are `{ "error": { "code", "message", "details", "requestId" } }`. Use `code` in programs, never the message.\n- Unknown fields are refused.\n- Times need an offset, for example `2030-01-07T10:00:00+05:30`. Money is in paise.\n- "Not yours" and "does not exist" give the same answer, 404.\n- Every access to a patient is written to the audit log.',
      '## Repeating a request\nCreating an appointment, an invoice, a payment or an exchange needs an `Idempotency-Key`. The approval of the helper is safe to repeat without one.',
      '## Limits\n- Login: 10 failed attempts in 15 minutes\n- Assistant and helper: 30 requests in 10 minutes for each person, and a daily token limit for the hospital\n- Body: 100 kB; CSV files 2 MB',
    ].join('\n\n') },
    servers: [{ url: '/api/v1' }], security: [{ login: [] }],
    tags: [...new Set(['Login', ...endpoints.map((e) => docOf(e)!.tag)])].map((name) => ({ name })), paths,
    components: { securitySchemes: { login: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }, schemas: shape.named,
      examples: Object.fromEntries(Object.entries(ERRORS).map(([code, [, message]]) => [code, { value: { error: { code, message, requestId: 'c0ffee00-0000-4000-8000-000000000000' } } }])) },
  };
}
