import { build } from 'esbuild'
import { sqliteBuild } from './sqlite-options.mjs'

const local = process.argv.includes('--local')
if (local) {
  const vite = await import('vite')
  await vite.build({ envDir: false, logLevel: 'warn' })
}
await build(sqliteBuild(local))
