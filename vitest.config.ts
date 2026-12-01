import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'shared',
          include: ['packages/shared/test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'fake-discord',
          include: ['packages/fake-discord/test/**/*.test.ts'],
          environment: 'node',
          testTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'server',
          include: ['apps/server/test/**/*.test.ts'],
          environment: 'node',
          testTimeout: 60_000,
          hookTimeout: 120_000,
          // DB tests share one PGlite instance per file; files still run in parallel.
          pool: 'forks',
        },
      },
      'apps/web/vitest.config.ts',
    ],
  },
});
