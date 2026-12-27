// Writes the documentation files, or with --check only says whether they are up to date.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pino } from 'pino';
import { jsonSchema, TOOLS, TOOLSET } from '../agent/tools.js';
import { createAi } from '../ai/client.js';
import { createAnalytics } from '../analytics.js';
import { createApi } from '../api.js';
import { memoryLimiter } from '../rate-limit.js';
import { toPostman } from './postman.js';

const folder = process.env.DOCS_FOLDER ?? '../../docs/generated', check = process.argv.includes('--check');
const logger = pino({ level: 'silent' });
// Only the list of addresses is needed. Nothing connects to a database here.
const { document } = createApi({ pool: {} as never, logger, limiter: memoryLimiter(), jwtSecret: 'x'.repeat(32), cookieSecure: true, analytics: createAnalytics({ logger }), ai: createAi({ logger }) });
const api = document();
const tools = { toolset: TOOLSET, note: 'The helper on the pages uses "helperArguments" (short names from earlier results). MCP clients use "mcpArguments" (ids). A tool with effect "write" only creates a proposal.',
  tools: [...TOOLS.values()].map((t) => ({ name: t.name, description: t.description, effect: t.effect, roles: t.roles, timeLimitSeconds: t.seconds, ...(t.effect === 'write' && { canBeUndone: !!t.undo, needsApproval: true }),
    ...(t.short && { helperArguments: jsonSchema(t.short.schema) }), mcpArguments: jsonSchema(t.args), ...(t.effect === 'read' && { result: jsonSchema(t.out) }) })) };
const wanted: Record<string, object> = { 'openapi.json': api, 'medicore.postman_collection.json': toPostman(api), 'agent-tools.json': tools };
await mkdir(folder, { recursive: true });
const old: string[] = [];
for (const [name, content] of Object.entries(wanted)) {
  const text = `${JSON.stringify(content, null, 2)}\n`, file = `${folder}/${name}`;
  if (check) { if ((await readFile(file, 'utf8').catch(() => '')).replaceAll('\r\n', '\n') !== text) old.push(name); } else await writeFile(file, text);
}
if (old.length) { console.error(`Out of date: ${old.join(', ')}. Run: npm run docs`); process.exitCode = 1; } else console.log(check ? 'The documentation files are up to date' : `Written: ${Object.keys(wanted).join(', ')}`);
