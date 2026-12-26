// Serves the documentation: /api/v1/docs (Swagger UI) and /api/v1/openapi.json. It contains no data and no secret.
import { createRequire } from 'node:module';
import path from 'node:path';
import { Router, static as files } from 'express';

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MediCore API</title>
<link rel="stylesheet" href="docs/files/swagger-ui.css"></head><body><main id="ui"></main><script src="docs/files/swagger-ui-bundle.js"></script><script src="docs/start.js"></script></body></html>`;
const START = `SwaggerUIBundle({ url: 'openapi.json', dom_id: '#ui', deepLinking: true, docExpansion: 'none', filter: true, persistAuthorization: false, validatorUrl: null, defaultModelsExpandDepth: 0 });`;

export function docsRoutes(document: () => object) {
  const folder = path.dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));
  let ready: object | undefined;
  return Router()
    .get('/openapi.json', (_req, res) => { res.json(ready ??= document()); })
    .get('/docs', (req, res) => { if (req.originalUrl.split('?')[0]!.endsWith('/')) res.redirect('../docs'); else res.type('html').send(HTML); })
    .get('/docs/start.js', (_req, res) => { res.type('js').send(START); })
    .use('/docs/files', files(folder, { index: false, fallthrough: false }));
}
