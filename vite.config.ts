import { relative, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig, normalizePath } from 'vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const deployment = process.env.CLASSY_DEPLOYMENT
const web = resolve('apps/web/src')
const styles = normalizePath(resolve(web, 'styles.css'))

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: deployment ? {
      '@/lib/deployment': resolve(deployment, 'client.tsx'),
    } : {},
  },
  server: { port: 3000, strictPort: true },
  build: {
    outDir: '.output/public',
    rolldownOptions: {
      output: {
        // Cache the parsers independently of editing code and group small syntax grammars for offline installs.
        codeSplitting: {
          groups: [{
            name: 'framework',
            test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler|@tanstack)[\\/]/,
            includeDependenciesRecursively: false,
          }, {
            name: 'editor-parsers',
            test: /[\\/]node_modules[\\/](?:yaml|htmlparser2|entities)[\\/]/,
            includeDependenciesRecursively: false,
          }, {
            name: 'legacy-modes',
            test: /[\\/]@codemirror[\\/]legacy-modes[\\/]/,
            includeDependenciesRecursively: false,
            maxSize: 140_000,
          }],
        },
      },
    },
  },
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      routesDirectory: './apps/web/src/routes',
      generatedRouteTree: './apps/web/src/routeTree.gen.ts',
    }),
    deployment ? {
      name: 'deployment-styles',
      enforce: 'pre',
      transform(css, id) {
        if (id !== styles) return
        const source = normalizePath(relative(web, resolve(deployment)))
        return css + '\n@source ' + JSON.stringify(source) + ';'
      },
    } : undefined,
    tailwindcss(),
    viteReact(),
    {
      name: 'offline-assets',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        const assets = ['/', '/assets/logo.svg', '/assets/favicon.svg', '/manifest.webmanifest',
          '/assets/apple-touch-icon.png', '/assets/icon-192.png', '/assets/icon-512.png',
          ...Object.keys(bundle).filter(path => path.startsWith('assets/')).map(path => '/' + path)]
        const source = readFileSync('scripts/service-worker.js', 'utf8').replace('PRECACHE', JSON.stringify(assets))
        const hash = createHash('sha256').update(source).update(readFileSync('index.html')).digest('hex')
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('BUILD_ID', JSON.stringify(hash)) })
      },
    },
  ],
})
