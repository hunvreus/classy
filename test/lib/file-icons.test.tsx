import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { WorkspaceEntryIcon } from '@/lib/workspace/file-icons'
import { fileTypeByExtension } from '@/lib/workspace/file-types'

it.each([
  ['Report.doc', 'doc-01'],
  ['Report.v2.DOCX', 'doc-01'],
  ['Report.PDF', 'pdf-01'],
  ['Data.csv', 'sheet'],
  ['Data.tsv', 'sheet'],
  ['Budget.ods', 'sheet'],
  ['Budget.xls', 'sheet'],
  ['Budget.xlsx', 'sheet'],
  ['Slides.odp', 'presentation-01'],
  ['Slides.ppt', 'presentation-01'],
  ['Slides.pptx', 'presentation-01'],
  ['Readme.txt', 'file-text'],
  ['Letter.rtf', 'file-text'],
  ['Draft.md', 'file-text'],
  ['Draft.MARKDOWN', 'file-text'],
  ['Draft.mdown', 'file-text'],
  ['Photo.jpg', 'image-01'],
  ['Clip.webm', 'video-01'],
  ['Recording.wav', 'music-note-02'],
  ['Archive.zip', 'archive-01'],
  ['Archive.rar', 'archive-01'],
  ['Archive.tar.gz', 'archive-01'],
  ['App.tsx', 'source-code'],
  ['Data.unknown', 'file-empty-02'],
  ['Data.constructor', 'file-empty-02'],
  ['pdf', 'file-empty-02'],
  ['.csv', 'file-empty-02'],
])('shows the file type for %s without reading the file', (name, symbol) => {
  const markup = renderToStaticMarkup(<WorkspaceEntryIcon name={name} />)
  expect(markup).toContain(`data-symbol="${symbol}"`)
})

it.each([
  [{ kind: 'note', extension: 'pdf' }, 'file-text'],
  [{ kind: 'video', extension: 'webm' }, 'video-01'],
  [{ kind: 'audio', extension: 'webm' }, 'music-note-02'],
  [{ kind: 'file', extension: 'webm', contentType: 'audio/webm' }, 'music-note-02'],
  [{ kind: 'file', contentType: 'VIDEO/MP4' }, 'video-01'],
  [{ kind: 'file', contentType: 'application/zip' }, 'archive-01'],
  [{ kind: 'file', contentType: 'text/plain; charset=utf-8' }, 'file-text'],
  [{ kind: 'file', contentType: 'text/markdown' }, 'file-text'],
  [{ kind: 'document', contentType: 'application/pdf' }, 'pdf-01'],
  [{ kind: 'file', contentType: 'text/csv; charset=utf-8' }, 'sheet'],
  [{ kind: 'file', extension: 'DOCX', contentType: 'application/octet-stream' }, 'doc-01'],
  [{ kind: 'file', extension: '.PDF' }, 'pdf-01'],
  [{ kind: 'file', extension: 'csv', contentType: 'text/plain' }, 'sheet'],
  [{ kind: 'file', extension: 'png' }, 'image-01'],
  [{ kind: 'file', extension: null, contentType: null }, 'file-empty-02'],
] as const)('uses note, media and document metadata for %o', (props, symbol) => {
  const markup = renderToStaticMarkup(<WorkspaceEntryIcon {...props} className="size-4" />)
  expect(markup).toContain(`data-symbol="${symbol}"`)
  expect(markup).toContain('aria-hidden="true"')
  expect(markup).toContain('size-4')
})

it('has matching filename and MIME icons for every supported upload format', () => {
  for (const [extension, { mimeType }] of fileTypeByExtension) {
    const fromName = renderToStaticMarkup(<WorkspaceEntryIcon name={`file.${extension}`} />)
    const fromMime = renderToStaticMarkup(<WorkspaceEntryIcon contentType={mimeType} />)
    expect(fromName, extension).not.toContain('data-symbol="file-empty-02"')
    expect(fromMime, mimeType).toEqual(fromName)
  }
})
