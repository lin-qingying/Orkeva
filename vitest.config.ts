import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Exercise this checkout, not a missing or stale workspace dist/ directory.
  resolve: {
    alias: {
      '@orkeva/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
      '@orkeva/shared': fileURLToPath(new URL('./packages/shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/web/src/**/*.test.tsx'],
  },
});
