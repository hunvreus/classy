import { readFile } from 'node:fs/promises'
import tailwindcss from '@tailwindcss/vite'
import { build as buildStyles } from 'vite'
import { build } from 'esbuild'
import assert from 'node:assert/strict'

async function loadStyles() {
  if (process.env.CLASSY_EDITOR_CSS) return readFile(process.env.CLASSY_EDITOR_CSS, 'utf8')
  const result = await buildStyles({
    configFile: false,
    logLevel: 'error',
    plugins: [tailwindcss()],
    build: { write: false, rolldownOptions: { input: 'apps/web/src/styles.css' } },
  })
  const css = [result].flat().flatMap(build => build.output).find(file => file.fileName.endsWith('.css'))
  assert.ok(css, 'Vite did not emit the app stylesheet')
  return css.source
}

export async function buildEditorFixture() {
  const { outputFiles } = await build({
    entryPoints: ['scripts/test/drive-editor.ts'], bundle: true, write: false, platform: 'browser',
    outdir: 'editor-fixture', loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    tsconfig: 'tsconfig.json', external: ['pdfjs-dist', 'pdfjs-dist/*'],
  })
  const script = outputFiles.find(file => file.path.endsWith('.js'))
  assert.ok(script, 'esbuild did not emit the editor script')
  const styles = outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text)
  return { script: script.text, styles: [await loadStyles(), ...styles].join('\n') }
}
