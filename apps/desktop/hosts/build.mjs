import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const outDir = resolve(process.argv[2])
const editor = process.argv[3] === 'editor'
const dir = fileURLToPath(new URL('.', import.meta.url))
const bundle = (entry, write) => build({
  configFile: false,
  base: './',
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __CLASSY_BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  root: resolve(dir, '../../..'),
  publicDir: false,
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss()],
  build: {
    outDir,
    write,
    emptyOutDir: outDir === resolve(dir, '../tauri/dist'),
    rolldownOptions: {
      onwarn(warning, warn) {
        if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning)
      },
    },
    lib: { entry: resolve(dir, entry), formats: [editor ? 'es' : 'iife'], name: 'ClassyHosts', fileName: () => 'hosts.js', cssFileName: 'hosts' },
  },
})
if (editor) {
  await bundle('../tauri/ui/editor.tsx', true)
  await copyFile(resolve(dir, '../tauri/ui/index.html'), resolve(outDir, 'index.html'))
  // Windows resources use a single PNG in an ICO directory.
  const png = await readFile(resolve(dir, '../../../public/assets/icon-192.png'))
  const header = Buffer.from([0, 0, 1, 0, 1, 0, 192, 192, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0])
  header.writeUInt32LE(png.length, 14)
  await writeFile(resolve(outDir, 'classy.ico'), Buffer.concat([header, png]))
} else {
  await bundle('main.tsx', true)
  await copyFile(resolve(dir, 'index.html'), resolve(outDir, 'index.html'))

  // WebKit supplies the selected origin. Keep every asset inside the local document.
  const [{ output }] = await bundle('login.tsx', false)
  const js = output.find(file => file.type === 'chunk').code
  const css = output.find(file => file.fileName.endsWith('.css')).source
  await writeFile(resolve(outDir, 'login.html'), `<!doctype html>
  <html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self' classy-hosts:; base-uri 'none'; form-action 'none'">
  <meta name="theme-color" content="#1b1c1e"><title>Sign in to Classy</title><style>${css}</style></head>
  <body class="login"><div id="root" data-host-ticket="__CLASSY_HOST_TICKET__"></div><script>${js.replaceAll(/<\/script/gi, '<\\/script')}</script></body></html>`)
}
