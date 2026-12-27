import { createSandbox } from './app.js';
import { withSecretFiles } from '../secrets.js';

const { PARTNER_KEY: key, WEBHOOK_URL: webhookUrl, WEBHOOK_SECRET: webhookSecret, NODE_ENV } = withSecretFiles();
if (NODE_ENV === 'production') throw new Error('The sandbox is for training only');
if (!key || key.length < 32) console.warn('PARTNER_KEY is missing: the sandbox refuses all requests');
// Without a key nothing may match, so a random one is used.
const { app } = createSandbox({ key: key && key.length >= 32 ? key : crypto.randomUUID(), webhookUrl, webhookSecret });
const server = app.listen(Number(process.env.PORT ?? 4010), () => console.log('Sandbox started'));
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
