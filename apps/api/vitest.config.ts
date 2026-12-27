import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/**/*.test.ts'], fileParallelism: false, testTimeout: 20_000, hookTimeout: 60_000,
    coverage: { provider: 'v8', include: ['src/**'], exclude: ['src/demo.ts', 'src/server.ts', 'src/worker.ts', 'src/sandbox/server.ts', 'src/agent/demo.ts', 'src/**/evaluate.ts', 'src/db/seed-history.ts', 'src/docs/write.ts', 'src/ops/drill.ts', 'src/ops/create-hospital.ts'], reporter: ['text-summary', 'json-summary', 'html'],
      thresholds: { lines: 90, branches: 80 } } },
});
