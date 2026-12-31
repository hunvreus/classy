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
        // Keep the framework and its dependencies together, then group the
        // static imports required by every page before the optional UI.
        codeSplitting: {
          groups: [{
            name: 'framework',
            test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler|@tanstack)[\\/]/,
          }, {
            name: 'editor-parsers',
            test: /[\\/]node_modules[\\/](?:yaml|htmlparser2|entities)[\\/]/,
            includeDependenciesRecursively: false,
          }, {
            name: 'legacy-modes',
            test: /[\\/]@codemirror[\\/]legacy-modes[\\/]/,
            includeDependenciesRecursively: false,
            maxSize: 140_000,
          }, {
            // The first module can start a note's session check before React.
            // Keep Vite's preload polyfill here so the HTML entry stays import-only.
            name: 'access',
            test: /[\\/]apps[\\/]web[\\/]src[\\/]startup\.ts$|modulepreload-polyfill/,
          }, {
            name: 'startup',
            test: /[\\/]apps[\\/]web[\\/]src[\\/]main\.tsx$/,
          }, {
            name: 'controls',
            test: /[\\/]components[\\/]ui[\\/](?:avatar|checkbox|field|input-group|tooltip|dialog)\.tsx$/,
          }, {
            // The workspace reads Markdown without loading CodeMirror.
            name: 'markdown',
            test: /[\\/]node_modules[\\/]@lezer[\\/]markdown[\\/]/,
          }, {
            name: 'editor-html',
            test: /[\\/]node_modules[\\/]@codemirror[\\/]lang-html[\\/]/,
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
          ...Object.keys(bundle)
            // KaTeX also ships WOFF and TTF copies of each WOFF2 font.
            .filter(path => path.startsWith('assets/') && !/^assets\/KaTeX_.*\.(woff|ttf)$/.test(path))
            .map(path => '/' + path)]
        const source = readFileSync('scripts/service-worker.js', 'utf8').replace('PRECACHE', JSON.stringify(assets))
        const hash = createHash('sha256').update(source).update(readFileSync('index.html')).digest('hex')
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('BUILD_ID', JSON.stringify(hash)) })
      },
    },
  ],
})
