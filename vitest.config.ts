import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@mediarr/shared': src('./packages/shared/src/index.ts'),
      '@mediarr/db': src('./packages/db/src/index.ts'),
      '@mediarr/module-api': src('./packages/module-api/src/index.ts'),
      '@mediarr/queue': src('./packages/queue/src/index.ts'),
      '@mediarr/module-tv': src('./modules/tv/src/index.ts'),
    },
  },
  test: {
    include: ['apps/*/src/**/*.test.ts', 'packages/*/src/**/*.test.ts', 'modules/*/src/**/*.test.ts'],
    environment: 'node',
  },
});