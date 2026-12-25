// Shows the agent and MCP step by step: another program proposes, a person approves, and a repeated click does nothing.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = process.env.DEMO_BASE_URL ?? 'http://localhost:4000', password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('Set DEMO_PASSWORD');
async function call(token: string | null, method: string, path: string, body?: object) {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) as any };
}
function check(label: string, good: unknown) {
  if (!good) throw new Error(`Not as expected: ${label}`);
  console.log(`  OK  ${label}`);
}
const token = (await call(null, 'POST', '/auth/login', { email: 'patient3@blr.example.test', password })).json?.data?.accessToken as string;
check('Patient 3 logs in', token);
const booked = async () => ((await call(token, 'GET', `/appointments?pageSize=100&status=booked&from=${new Date().toISOString()}`)).json.data as { id: string }[]).length;
const first = await booked();

console.log('\nAnother program connects with MCP');
const mcp = new Client({ name: 'medicore-demo', version: '1.0.0' });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/v1/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }) as Parameters<typeof mcp.connect>[0]);
const { tools } = await mcp.listTools();
for (const t of tools) console.log(`      ${t.annotations?.readOnlyHint ? 'reads   ' : 'proposes'}  ${t.name}`);
check('There is no tool to approve something', !tools.some((t) => t.name.includes('approve')));
const use = async (name: string, args: Record<string, unknown> = {}) => await mcp.callTool({ name, arguments: args }) as any;
const doctor = (await use('list_doctors')).structuredContent.doctors[0];
const times = (await use('find_free_times', { doctorId: doctor.doctorId, from: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10), days: 14 })).structuredContent.times;
check(`It finds free times of ${doctor.doctor}, for example ${times[0].local}`, times.length);
const bad = await use('find_free_times', { doctorId: doctor.doctorId, from: 'tomorrow', days: 900 });
check(`Wrong values are refused (${JSON.parse(bad.content[0].text).code})`, bad.isError);
const proposed = (await use('book_appointment', { doctorId: doctor.doctorId, startsAt: times[0].startsAt })).structuredContent;
check('It proposes a booking', proposed.status === 'waiting_for_approval');
check('Nothing is booked yet', await booked() === first);

console.log('\nThe person decides');
const approve = () => call(token, 'POST', `/agent/runs/${proposed.proposalId}/approve`, { revision: 1 });
const clicks = await Promise.all([approve(), approve(), approve()]);
check('Three clicks on "Approve" at the same moment', clicks.every((c) => c.status === 200 && c.json.data.status === 'done'));
check('Exactly one appointment is booked', await booked() === first + 1);
const undone = await call(token, 'POST', `/agent/runs/${proposed.proposalId}/undo`);
check('Undo removes it again', undone.json?.data?.status === 'undone' && await booked() === first);
await mcp.close();
console.log('\nAgent demo finished: everything behaved as expected.');
export {};
