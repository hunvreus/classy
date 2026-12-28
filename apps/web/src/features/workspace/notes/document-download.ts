import type { EditorView } from '@codemirror/view'
import DOMPurify from 'dompurify'
import { marked, Renderer } from 'marked'
import { downloadFile } from '@/lib/files/download'
import { desktop } from '@/lib/desktop'
import { resolveImage } from '@/lib/editor/file-embed'
import { workspaceFiles } from '@/lib/editor/link-format'
import type { EmbedTarget } from '@/lib/editor/link-format'
import { renderExportHtmlDocument } from '@/lib/export-html-shared'
import { sanitizeEntryName } from '@/lib/workspace/names'

export type DocumentFormat = 'markdown' | 'html' | 'print'
export type DocumentFiles = {
  targets?: EmbedTarget[]
  folder?: string
  save?: (name: string, text: string) => Promise<unknown>
}

async function embed(target: EmbedTarget) {
  const load = async () => {
    const response = await fetch(target.url, { redirect: 'error' })
    if (!response.ok) throw new Error('Image unavailable')
    return response.blob()
  }
  const blob = await (target.local?.load() ?? load())
  if (!/^image\/(png|jpeg|gif|webp|bmp|avif|svg\+xml)$/i.test(blob.type)) return
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(blob)
  })
}

export async function renderDocument(source: string, resolve: (href: string) => EmbedTarget | undefined) {
  const images: { href: string; text: string }[] = []
  const renderer = new Renderer()
  // Keep untrusted HTML and remote image URLs out of the browser's resource loader.
  renderer.html = () => ''
  renderer.image = token => '<img alt="' + (images.push(token) - 1) + '">'
  const body = marked.parse(source, { async: false, renderer })
  const article = document.createElement('article')
  const fragment = DOMPurify.sanitize(body, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p','br','hr','blockquote','em','del','strong','code','pre','a','img','ul','ol','li',
      'table','thead','tbody','tr','th','td','h1','h2','h3','h4','h5','h6','input'],
    ALLOWED_ATTR: ['href','title','alt','align','type','disabled','checked','start'],
  })
  if (!fragment) throw new Error('Unable to render document')
  article.append(fragment)
  const cache = new Map<string, string | undefined>()
  for (const image of article.querySelectorAll('img')) {
    const { href, text } = images[Number(image.alt)]
    const target = resolve(href)
    if (target && !cache.has(href)) cache.set(href, await embed(target).catch(() => undefined))
    const data = cache.get(href)
    if (data) {
      image.src = data
      image.alt = text
    } else image.replaceWith(document.createTextNode(text || '[Image]'))
  }
  return article
}

async function printDocument(article: HTMLElement) {
  article.className = 'classy-print'
  document.body.append(article)
  try {
    await Promise.all(Array.from(article.querySelectorAll('img'), image => image.decode().catch(() => {})))
    window.print()
  } finally {
    article.remove()
  }
}

export async function downloadDocument(view: EditorView, filename: string, format: DocumentFormat, files: DocumentFiles) {
  const state = view.state
  const stem = sanitizeEntryName(filename.replace(/\.(md|mdown|markdown)$/i, ''))
  let text = state.doc.toString()
  if (format !== 'markdown') {
    const local = state.facet(resolveImage)[0]
    const fileAt = workspaceFiles(files.targets ?? [], files.folder ?? '')
    const article = await renderDocument(text, href => local?.(href) ?? fileAt(href))
    if (format === 'print') return printDocument(article)
    text = renderExportHtmlDocument(stem, article.innerHTML)
  }
  const name = stem + (format === 'markdown' ? '.md' : '.html')
  const save = files.save ?? desktop()?.classyDownload
  if (save) return save(name, text)
  const url = URL.createObjectURL(new Blob([text], { type: 'text/' + format + ';charset=utf-8' }))
  downloadFile(url, name)
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
