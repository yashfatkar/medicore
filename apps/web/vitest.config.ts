import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: { environment: 'jsdom', globals: true, setupFiles: ['test/setup.ts'], include: ['test/**/*.test.{ts,tsx}'],
    coverage: { provider: 'v8', include: ['src/**'], reporter: ['text-summary', 'json-summary', 'html'],
      // Whole pages are covered by apps/e2e, which this number does not see.
      thresholds: { lines: 55 } } },
});
