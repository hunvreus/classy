import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'sqlite',
  schema: ['./packages/server/db/app-schema.ts', './packages/server/db/auth-schema.ts'],
  out: './packages/server/db/migrations',
})
