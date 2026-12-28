import { fileContentUrl } from '@/lib/workspace/file-api'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, Minus, Plus } from '@/components/icons'
import { useScrollRef, type ScrollChange } from '../scroll'
import { formatSize } from './file-info'
import type { PDFDocumentProxy } from 'pdfjs-dist'

import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import type { FileAsset } from '@/lib/workspace/types'

export function FileViewer({
  file,
  onScrollChange,
}: {
  file?: FileAsset
  onScrollChange: ScrollChange
}) {
  const [attempt, retry] = useState(0)
  if (!file || (!file.deletedAt && file.state !== 'ready')) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <h1>
              {file && ['uploading', 'reserved'].includes(file.state)
                ? 'Upload in progress'
                : 'File unavailable'}
            </h1>
          </EmptyTitle>
          {!file && <EmptyDescription>This file is missing or you no longer have access.</EmptyDescription>}
        </EmptyHeader>
      </Empty>
    )
  }
  // Drive can replace the bytes without changing the file ID.
  const url = fileContentUrl(file.workspaceId, file.id) + (file.deletedAt ? '?trash=1' : '')
  return (
    <FileContent
      key={url + ':' + file.updatedAt + ':' + attempt}
      file={file}
      url={url}
      retry={() => retry(attempt + 1)}
      onScrollChange={onScrollChange}
    />
  )
}

export function FileContent({
  file,
  url,
  retry,
  onScrollChange,
}: {
  file: Pick<FileAsset, 'name' | 'size' | 'mimeType' | 'kind'>
  url: string
  retry: () => void
  onScrollChange: ScrollChange
}) {
  const pdf = file.mimeType === 'application/pdf'
  const image = file.kind === 'image'
  const playable = file.kind === 'video' || file.kind === 'audio'
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [zoom, setZoom] = useState(1)
  const [size, setSize] = useState<{ width: number; height: number }>()
  const [page, setPage] = useState(1)
  const [document, setDocument] = useState<PDFDocumentProxy>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [scroller, attachScroller] = useScrollRef(onScrollChange)

  useEffect(() => {
    if (!pdf) return
    const controller = new AbortController()
    const { signal } = controller
    void import('@/lib/files/pdf')
      .then(async ({ openPdf }) => {
        if (signal.aborted) return
        const task = openPdf(url)
        signal.addEventListener('abort', () => void task.destroy())
        const doc = await task.promise
        if (!signal.aborted) setDocument(doc)
      })
      .catch(() => {
        if (!signal.aborted) setStatus('error')
      })
    return () => controller.abort()
  }, [pdf, url])

  useEffect(() => {
    const el = canvas.current
    if (!document || !el) return
    const controller = new AbortController()
    const { signal } = controller
    scroller.current?.scrollTo(0, 0)
    void import('@/lib/files/pdf')
      .then(({ paintPage }) => paintPage(document, page, el, 1600, signal))
      .then(() => {
        if (!signal.aborted) setStatus('ready')
      })
      .catch(() => {
        if (!signal.aborted) setStatus('error')
      })
    return () => controller.abort()
  }, [document, page])

  if (status === 'error' || (!pdf && !image && !playable)) {
    return (
      <Empty role={status === 'error' ? 'alert' : 'status'}>
        <EmptyHeader>
          <EmptyTitle>{status === 'error' ? 'Could not load preview' : 'Preview unavailable'}</EmptyTitle>
          <EmptyDescription>
            {file.mimeType} · {formatSize(file.size)}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center gap-2">
          <Button size="sm" asChild>
            <a href={url} download={file.name}>
              Download
            </a>
          </Button>
          {status === 'error' && (
            <Button variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          )}
        </EmptyContent>
      </Empty>
    )
  }

  const media = {
    controls: true,
    hidden: status === 'loading',
    src: url,
    'aria-label': file.name,
    onLoadedMetadata: () => setStatus('ready'),
    onError: () => setStatus('error'),
  }
  return (
    <>
      <div
        ref={attachScroller}
        style={image ? { containerType: 'size' } : undefined}
        className="relative flex min-h-0 flex-1 overflow-auto scrollbar p-4"
      >
        {status === 'loading' && (
          <div role="status" aria-label={`Loading ${file.name}`} className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            Loading preview…
          </div>
        )}
        {pdf ? (
          <canvas
            ref={canvas}
            aria-label={file.name + ', page ' + page}
            className="m-auto h-auto max-w-none shrink-0"
            style={{
              width: 'min(' + 100 * zoom + '%, ' + 850 * zoom + 'px)',
              visibility: status === 'ready' ? 'visible' : 'hidden',
            }}
          />
        ) : image ? (
          <img
            alt={file.name}
            src={url}
            onLoad={({ currentTarget }) => {
              setSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })
              setStatus('ready')
            }}
            onError={media.onError}
            hidden={status === 'loading'}
            className="m-auto h-auto max-w-none shrink-0"
            style={size && { width: fittedImageWidth(size, zoom) }}
          />
        ) : file.kind === 'video' ? (
          <video {...media} className="m-auto max-h-full w-full" />
        ) : (
          <audio {...media} className="m-auto w-full max-w-lg" />
        )}
      </div>
      {(pdf || image) && (
        <footer className="flex flex-wrap items-center justify-center gap-1 p-2 text-muted-foreground">
          {document && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Previous page"
                disabled={page === 1 || status === 'loading'}
                onClick={() => {
                  setStatus('loading')
                  setPage(page - 1)
                }}
              >
                <ChevronLeft />
              </Button>
              <span className="text-sm tabular-nums">
                {page} / {document.numPages}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Next page"
                disabled={page === document.numPages || status === 'loading'}
                onClick={() => {
                  setStatus('loading')
                  setPage(page + 1)
                }}
              >
                <ChevronRight />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom out"
            disabled={zoom <= 0.25}
            onClick={() => setZoom(zoom - 0.25)}
          >
            <Minus />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Reset zoom"
            className="w-16 tabular-nums"
            onClick={() => setZoom(1)}
          >
            {zoom * 100}%
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom in"
            disabled={zoom >= 4}
            onClick={() => setZoom(zoom + 0.25)}
          >
            <Plus />
          </Button>
        </footer>
      )}
    </>
  )
}

// At 100% a small image keeps its natural size and a large image fits both axes.
// Scale that fitted width so resizing the viewer keeps the selected zoom.
function fittedImageWidth({ width, height }: { width: number; height: number }, zoom: number) {
  return `calc(min(${width}px, 100cqw, ${100 * width / height}cqh) * ${zoom})`
}
