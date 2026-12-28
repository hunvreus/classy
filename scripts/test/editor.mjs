import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const project = 'apps/desktop/tauri'
const ext = process.platform === 'win32' ? '.exe' : ''
const cargo = (...args) => execFileSync('cargo', ['build', '--locked', ...args], { stdio: 'inherit' })
cargo('-p', 'classy-sync')
cargo('--manifest-path', join(project, 'Cargo.toml'), '--features', 'smoke')

const dir = mkdtempSync(join(tmpdir(), 'classy-editor-'))
try {
  const editor = join(project, 'target/debug')
  const binary = join(dir, 'classy-desktop' + ext)
  copyFileSync(join(editor, 'classy-desktop' + ext), binary)
  copyFileSync('target/debug/classy-sync' + ext, join(dir, 'classy-sync' + ext))
  const loader = join(editor, 'WebView2Loader.dll')
  if (ext && existsSync(loader)) copyFileSync(loader, join(dir, 'WebView2Loader.dll'))
  // WebKit has separate cookie lookup paths for IPs and named hosts.
  for (const extra of [[], ['--editor-hostname']]) {
    execFileSync(process.execPath, ['scripts/test/accounts.mjs', '--node-only', '--editor-only', ...extra], {
      stdio: 'inherit',
      env: { ...process.env, CLASSY_TAURI_TEST: binary },
    })
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
