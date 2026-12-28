import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { migrate } from '../../apps/server/src/migrate'

const d1 = process.argv.includes('--d1')
const dir = mkdtempSync(join(tmpdir(), 'classy-'))
try {
  const file = join(dir, 'directory_test')
  migrate(file)
  const result = spawnSync('pnpm', ['exec', 'vitest', 'run', 'test/db', '--no-file-parallelism', ...process.argv.slice(2).filter(arg => arg !== '--d1')], {
    // Vitest applies the environment override after CLI flags. These files share one SQLite volume.
    env: { ...process.env, VITEST_MAX_WORKERS: '1', DATABASE_URL: pathToFileURL(file).href, RUN_DB_TESTS: '1', TEST_D1: d1 ? '1' : '0' },
    stdio: 'inherit',
  })
  process.exitCode = result.status ?? 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
