import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { it } from 'vitest'

// Node loads these packages directly in both the dev and built servers.
// Imports resolved only by Vite must fail here before they can break startup.
it('loads the shared contracts with the native Node module resolver', async () => {
  const names = (await readdir('packages/contracts'))
    .filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'))
    .map(name => '@classy/contracts/' + name.slice(0, -3))
  await promisify(execFile)(process.execPath, [
    '--input-type=module', '-e', 'for (const name of process.argv.slice(1)) await import(name)', ...names,
  ])
})
