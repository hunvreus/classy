// System WebKit can lack Iterator helpers in both the editor and the worker.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
// The desktop bundle only permits same-origin worker scripts.
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url&no-inline'

GlobalWorkerOptions.workerSrc = worker

export function openPdf(url: string) {
  return getDocument({ url })
}

export async function paintPage(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  width: number,
  signal: AbortSignal,
) {
  const page = await pdf.getPage(pageNumber)
  signal.throwIfAborted()
  const base = page.getViewport({ scale: 1 })
  const scale = Math.min(width / base.width, 4096 / Math.max(base.width, base.height))
  const viewport = page.getViewport({ scale })
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const task = page.render({ canvas, viewport })
  const cancel = () => task.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await task.promise
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function firstPage(url: string, canvas: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted()
  const task = openPdf(url)
  const cancel = () => void task.destroy()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await paintPage(await task.promise, 1, canvas, 800, signal)
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) await task.destroy()
  }
}
