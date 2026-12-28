import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { unwatchFile, watch, watchFile } from 'node:fs'
import { promisify } from 'node:util'
import { context } from 'esbuild'
import { createServer } from 'vite'
import { sqliteBuild } from './sqlite-options.mjs'

const port = Number(process.argv[2] ?? 3210)
if (!Number.isInteger(port) || port < 1024 || port > 65533) throw Error('Expected a port from 1024 to 65533')
const host = '127.0.0.1'
const target = 'http://' + host + ':' + (port + 2)
const outfile = '.tmp/dev/local-' + port + '.mjs'
const run = promisify(execFile)
let child
let closing = false
let ready = Promise.withResolvers()
let online = false
async function stop() {
  const current = child
  child = undefined
  online = false
  if (!current || current.exitCode !== null || current.signalCode !== null) return
  const done = once(current, 'exit')
  current.kill('SIGTERM')
  await done
}
// esbuild leaves shared packages external. Use a fresh Node resolver so an
// invalid import never replaces the last working API or reuses a cached module.
async function checkContracts(outputs) {
  const imports = Object.values(outputs).flatMap(output => output.imports.map(item => item.path))
  const contracts = new Set(imports.filter(name => name.startsWith('@classy/contracts/')))
  if (contracts.size) await run(process.execPath, [
    '--input-type=module', '-e', 'for (const name of process.argv.slice(1)) await import(name)', ...contracts,
  ])
}
async function restart() {
  const previous = ready
  ready = Promise.withResolvers()
  previous.resolve(false)
  await stop()
  if (closing) return
  const next = spawn(process.execPath, [outfile, String(port), String(port + 2)], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  })
  child = next
  const started = ready
  next.once('message', () => {
    if (child === next) {
      online = true
      started.resolve(true)
    }
  })
  next.once('error', (error) => {
    started.resolve(false)
    console.error(error)
  })
  next.once('exit', () => {
    started.resolve(false)
    if (child === next) {
      online = false
      console.error('Classy backend stopped. Save a server file to retry.')
    }
  })
}
// Vite calls bypass for HTTP requests and WebSocket upgrades.
async function waitForBackend(request, response) {
  let timer
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, 30000, false)
    })
    // A second save can replace the child while the first is still starting.
    while (!online) {
      const attempt = ready
      const ok = await Promise.race([attempt.promise, timeout])
      if (attempt !== ready) continue
      if (ok && online) break
      if (response) response.writeHead(503, { 'Retry-After': '1' }).end('Local API unavailable')
      return response ? request.url : false
    }
  } finally {
    clearTimeout(timer)
  }
}
const proxy = { target, ws: true, bypass: waitForBackend }
const server = await createServer({
  envDir: false,
  // Builds, tests and other local instances must not evict a running server's modules.
  cacheDir: 'node_modules/.vite-classy-' + port,
  server: {
    host,
    port,
    strictPort: true,
    fs: {
      deny: [
        '.env',
        '.env.*',
        '**/.dev.vars*',
        '**/.wrangler/**',
        '**/*.{sqlite,sqlite3,p12,pfx}',
        '*.{crt,pem,key}',
        '**/.git/**',
        '**/.data/**',
        '**/.tmp/**',
        '**/.output/**',
        '**/deploy/hetzner/secrets/**',
      ],
    },
    // Generated HTML and tsconfig files from other builds trigger a full editor reload.
    watch: {
      ignored: [
        '**/.data/**', '**/.tmp/**', '**/.output/**', '**/target/**',
        '**/apps/desktop/tauri/dist/**',
      ],
    },
    proxy: { '/llms.txt': proxy, '/llms-full.txt': proxy, '/api/': proxy, '/.well-known/': proxy, '/notes/': proxy },
  },
})
async function afterBuild(result) {
  if (closing) return
  if (!result.errors.length) {
    try {
      await checkContracts(result.metafile.outputs)
      await restart()
      return
    } catch (error) {
      console.error(error)
    }
  }
  if (!child) ready.resolve(false)
}
const build = await context({
  ...sqliteBuild(true),
  outfile,
  metafile: true,
  plugins: [{ name: 'restart-after-success', setup: ctx => ctx.onEnd(afterBuild) }],
})
await server.listen()

// Vite keeps transformed imports in memory even if its dependency cache
// disappears. Watch the committed index so a normal atomic swap is harmless.
const index = server.config.cacheDir + '/deps/_metadata.json'
watchFile(index, { interval: 1000, persistent: false }, (current, previous) => {
  if (!closing && previous.nlink && !current.nlink) {
    console.warn('Vite dependency cache disappeared. Restarting the web server.')
    void server.restart().catch(console.error)
  }
})
let timer
function rebuildOnChange(dir, extension) {
  return watch(dir, (_, file) => {
    if (closing || (file && !extension.test(file))) return
    clearTimeout(timer)
    timer = setTimeout(() => build.rebuild().catch(console.error), 200)
  })
}
const migrations = rebuildOnChange('packages/server/db/migrations', /\.sql$/)
const contracts = rebuildOnChange('packages/contracts', /\.(ts|json)$/)
await build.watch()
async function close() {
  if (closing) return
  closing = true
  unwatchFile(index)
  migrations.close()
  contracts.close()
  clearTimeout(timer)
  await build.dispose()
  await stop()
  await server.close()
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void close())
