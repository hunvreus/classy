import { defineConfig, configDefaults } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/lib\/auth$/, replacement: fileURLToPath(new URL('./packages/server/auth.ts', import.meta.url)) },
      { find: '@/db', replacement: fileURLToPath(new URL('./packages/server/db', import.meta.url)) },
      { find: '@/server', replacement: fileURLToPath(new URL('./packages/server/src', import.meta.url)) },
      { find: '@', replacement: fileURLToPath(new URL('./apps/web/src', import.meta.url)) },
    ],
  },
  test: {
    env: {
      ...(process.env.RUN_DB_TESTS === '1' ? {} : { DATABASE_URL: 'file::memory:' }),
      // Unit and SQLite fixtures own no remote rooms. HTTP adapter tests opt in explicitly.
      COLLAB_INTERNAL_URL: '',
      APP_STORAGE_LOCAL_ROOT: fileURLToPath(new URL('./.tmp/vitest-storage', import.meta.url)),
    },
    setupFiles: process.env.RUN_DB_TESTS === '1' && process.env.TEST_D1 === '1' ? ['test/db/d1.mjs'] : [],
    environment: 'node',
    exclude: [
      ...configDefaults.exclude,
      '.tmp/**',
      'apps/cli/test/**', // The CLI uses node --test before Vitest.
      ...(process.env.RUN_DB_TESTS === '1' ? [] : ['test/db/**']),
      ...(process.env.TEST_D1 === '1' ? [] : ['test/db/d1-*.test.mjs']),
    ],
  },
})
