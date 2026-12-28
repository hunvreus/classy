import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = dirname(fileURLToPath(import.meta.url))
const root = resolve(project, '../../..')
process.chdir(root)
const output = join(root, '.output')
const version = JSON.parse(readFileSync(join(project, 'tauri.conf.json'))).version
const run = (tool, args) => execFileSync(tool, args, { stdio: 'inherit' })
const cross = process.argv.includes('--windows-gnu')
const windows = cross || process.platform === 'win32'

if (process.platform === 'darwin' && !cross) {
  process.env.CLASSY_PRODUCT = 'editor'
  run('bash', ['apps/desktop/macos/build.sh'])
  process.exit(0)
}

if (!windows && process.platform !== 'linux') throw Error('Unsupported desktop target.')
if (windows && !cross && process.arch !== 'x64') throw Error('Build Windows installers on x64.')
if (!windows && !['x64', 'arm64'].includes(process.arch)) throw Error('Build Linux packages on x86_64 or arm64.')

const target = cross ? 'x86_64-pc-windows-gnu' : ''
const flags = ['build', '--release', '--locked', ...(cross ? ['--target', target] : [])]
process.env.CLASSY_DEFAULT_SERVER ??= 'https://app.classy.md'
const drive = join(project, '../windows')
run('cargo', [...flags, '-p', 'classy-sync'])
if (windows) run('cargo', [...flags, '--manifest-path', join(drive, 'Cargo.toml')])
run('cargo', [...flags, '--manifest-path', join(project, 'Cargo.toml')])

const editor = join(project, 'target', target, 'release')
const sync = join(root, 'target', target, 'release')
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, 'editor-'))
function install(source, relative) {
  const path = join(stage, relative)
  mkdirSync(dirname(path), { recursive: true })
  copyFileSync(source, path)
}

try {
  if (windows) {
    install(join(editor, 'classy-desktop.exe'), 'classy-editor.exe')
    install(join(sync, 'classy-sync.exe'), 'classy-sync.exe')
    install(join(drive, 'target', target, 'release', 'classy-drive.exe'), 'classy-drive.exe')
    if (cross || existsSync(join(editor, 'WebView2Loader.dll'))) {
      install(join(editor, 'WebView2Loader.dll'), 'WebView2Loader.dll')
    }
    install(join(project, 'dist', 'classy.ico'), 'classy.ico')
    install('LICENSE', 'LICENSE.txt')
    install(join(project, 'windows.nsi'), 'windows.nsi')
    const define = process.platform === 'win32' ? '/D' : '-D'
    run(process.env.MAKENSIS ?? 'makensis', [define + 'VERSION=' + version, join(stage, 'windows.nsi')])
    copyFileSync(join(stage, 'Classy-Editor.exe'), join(output, 'Classy-Editor-Windows-x86_64.exe'))
  } else {
    // dpkg-deb preserves the temporary directory's private permissions at the archive root.
    chmodSync(stage, 0o755)
    const arch = process.arch === 'x64' ? 'amd64' : 'arm64'
    install(join(editor, 'classy-desktop'), 'usr/lib/classy-editor/classy-editor')
    install(join(sync, 'classy-sync'), 'usr/lib/classy-editor/classy-sync')
    install('LICENSE', 'usr/share/doc/classy-editor/copyright')
    install('public/assets/icon-512.png', 'usr/share/icons/hicolor/512x512/apps/classy-editor.png')
    install(join(project, 'classy-editor.desktop'), 'usr/share/applications/classy-editor.desktop')
    mkdirSync(join(stage, 'usr/bin'))
    symlinkSync('../lib/classy-editor/classy-editor', join(stage, 'usr/bin/classy-editor'))
    mkdirSync(join(stage, 'DEBIAN'))
    writeFileSync(join(stage, 'DEBIAN/control'), [
      'Package: classy-editor', 'Version: ' + version, 'Architecture: ' + arch,
      'Maintainer: Classy <contact@classy.md>', 'Homepage: https://classy.md',
      'Depends: libwebkit2gtk-4.1-0, libgtk-3-0, libdbus-1-3, xdg-utils',
      'Recommends: fuse3, xdg-desktop-portal, gnome-keyring | keepassxc',
      'Description: Classy workspace and local Markdown editor', '',
    ].join('\n'))
    run('dpkg-deb', ['--root-owner-group', '--build', stage,
      join(output, 'Classy-Editor-Linux-' + (arch === 'amd64' ? 'x86_64' : arch) + '.deb')])
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}
