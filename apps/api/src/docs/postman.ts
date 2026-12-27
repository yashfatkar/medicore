// A Postman collection from the OpenAPI document. "Log in" saves the token for all other requests.
type Json = Record<string, any>;
export function toPostman(api: Json) {
  const item = (path: string, method: string, op: Json) => {
    const body = op.requestBody?.content, csv = body?.['text/csv'], example = body?.['application/json']?.example;
    const query = (op.parameters as Json[] ?? []).filter((p) => p.in === 'query').map((p) => ({ key: p.name, value: String(p.schema.default ?? (p.required ? { from: '2026-12-01', to: '2026-12-25' }[p.name as 'from' | 'to'] ?? '' : '')), disabled: !p.required }));
    const parts = path.slice(1).split('/').map((x) => x.replace(/^\{(\w+)\}$/, ':$1'));
    const params = (op.parameters as Json[] ?? []).filter((p) => p.in === 'path').map((p) => ({ key: p.name, value: p.schema.enum?.[0] ?? '{{patientId}}', description: p.name === 'id' ? 'Replace with the id that you need' : '' }));
    const save = op.operationId === 'login' ? ['const r = pm.response.json();', 'if (r.data) pm.collectionVariables.set("accessToken", r.data.accessToken);']
      : path === '/auth/me' ? ['const r = pm.response.json();', 'if (r.data && r.data.patientId) pm.collectionVariables.set("patientId", r.data.patientId);'] : [];
    return {
      name: op.summary, ...(save.length && { event: [{ listen: 'test', script: { type: 'text/javascript', exec: save } }] }),
      request: {
        method: method.toUpperCase(), description: op.description, ...(op.security && { auth: { type: 'noauth' } }),
        header: [...(body ? [{ key: 'Content-Type', value: csv ? 'text/csv' : 'application/json' }] : []), ...((op.parameters as Json[] ?? []).filter((p) => p.in === 'header').map((p) => ({ key: p.name, value: p.name === 'Idempotency-Key' ? '{{$guid}}' : p.example ?? '' }))),
          ...(path === '/mcp' ? [{ key: 'Accept', value: 'application/json, text/event-stream' }] : [])],
        url: { raw: `{{baseUrl}}/${parts.join('/')}`, host: ['{{baseUrl}}'], path: parts, query, variable: params },
        ...(body && { body: { mode: 'raw', raw: csv ? '' : JSON.stringify(op.operationId === 'login' ? { email: '{{email}}', password: '{{password}}' } : example ?? {}, null, 2), options: { raw: { language: csv ? 'text' : 'json' } } } }),
      },
    };
  };
  const all = Object.entries(api.paths as Json).flatMap(([path, ops]) => Object.entries(ops as Json).map(([method, op]) => ({ tag: op.tags[0], item: item(path, method, op) })));
  return {
    info: { name: 'MediCore API', description: 'Set the variables "email" and "password" (your DEMO_PASSWORD) first, then run Login > Log in. Do not share a collection with your password in it.', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    variable: [{ key: 'baseUrl', value: 'http://localhost:4000/api/v1' }, { key: 'email', value: 'patient1@blr.example.test' }, { key: 'password', value: '' }, { key: 'accessToken', value: '' }, { key: 'patientId', value: '' }],
    item: (api.tags as { name: string }[]).map(({ name }) => ({ name, item: all.filter((x) => x.tag === name).map((x) => x.item) })),
  };
}
