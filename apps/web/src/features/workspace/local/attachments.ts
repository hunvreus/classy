import { replacementEdits } from '@classy/contracts/merge'
import { ChangeSet } from '@codemirror/state'
import { finishPropertyEdit } from '@/lib/editor/properties'
import { hasPropertyInput } from '@/lib/editor/property-session'
import { propertyFiles } from '@/lib/editor/property-files'
import { syntaxTree } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { toast } from 'sonner'
import { referenceHref } from '@/lib/editor/references'
import { resolveImage } from '@/lib/editor/file-embed'
import { canEdit } from '@/lib/editor/helpers'
import { filePicker, openFileSelect } from '@/lib/editor/inline-actions'
import { escapeMarkdownLabel } from '@/lib/editor/link-format'
import { hasPrimaryModifier } from '@/lib/editor/modifiers'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import type { Disk } from './files'
import type { LocalFiles } from './use-local-files'

function imageType(path: string) {
  if (!path.split('/').at(-1)?.includes('.')) return
  const type = fileTypeForExtension(path.split('.').at(-1)?.toLowerCase() ?? '')
  return type?.kind === 'image' ? type.mimeType : undefined
}

export function localMarkdown(path: string) {
  const name = path.split('/').at(-1)!
  const href = path.split('/').map(part => encodeURIComponent(part)
    .replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
  return (imageType(path) ? '!' : '') + '[' + escapeMarkdownLabel(name.replace(/[\r\n]/g, ' ')) + '](' + href + ')'
}

export function localPath(href: string) {
  const raw = href.replace(/^<|>$/g, '').split(/[?#]/)[0]
  try {
    const path = decodeURIComponent(raw)
    if (path && !path.startsWith('/') && !/[:\\\0]/.test(path)) return path
  } catch {
    // A partially typed percent escape is not a file reference yet.
  }
}

export function insertLocal(
  view: EditorView,
  attach: LocalFiles['attach'],
  source: Parameters<LocalFiles['attach']>[0],
  from: number,
  to = from,
) {
  if (!canEdit(view.state)) return
  const before = view.state.doc
  if (hasPropertyInput(view.state) && !finishPropertyEdit(view)) {
    toast.error('Resolve the property edit before inserting a file.')
    return
  }
  const doc = view.state.doc
  if (before !== doc) {
    // The drop was measured before committing the property above it.
    const changes = ChangeSet.of(replacementEdits(before.toString(), doc.toString()), before.length, '\n')
    from = changes.mapPos(from, 1)
    to = changes.mapPos(to, 1)
  }
  void attach(source, paths => {
    if (!view.dom.isConnected || view.state.doc !== doc) {
      toast.error('The note changed. Insert the file again.')
      return
    }
    const insert = paths.map(localMarkdown).join('\n')
    // The owning file operation holds the read-only lock until this dispatch completes.
    view.dispatch({
      changes: { from, to, insert }, selection: { anchor: from + insert.length },
      scrollIntoView: true, userEvent: 'input.insert',
    })
    view.focus()
  })
}

export function attachmentTools(
  disk: Disk, id: string | undefined, attach: LocalFiles['attach'], open: (path: string) => void, revision = 0,
) {
  return [
    filePicker.of(true),
    propertyFiles.of({
      async pick(image) {
        let path: string | undefined
        await attach(image ? 'image' : 'all', paths => { path = paths[0] })
        return path
      },
      resolve(path) {
        if (!id || !path || path.startsWith('/') || /[:\\\0]/.test(path)) return
        return {
          kind: 'file', id, path, label: path.split('/').at(-1)!, url: path, contentType: imageType(path),
          local: { revision, available: () => disk.referenceAvailable(id, path), load: async () => (await disk.reference(id, path)).file, open: () => open(path) },
        }
      },
    }),
    resolveImage.of(url => {
      const path = localPath(url)
      const contentType = path && imageType(path)
      if (!id || !path || !contentType) return
      return {
        kind: 'file', id, path, label: path.split('/').at(-1)!, url, contentType,
        local: { revision, load: async () => (await disk.reference(id, path)).file, open: () => open(path) },
      }
    }),
    EditorView.updateListener.of(({ transactions, view }) => {
      for (const transaction of transactions) {
        for (const effect of transaction.effects) {
          if (effect.is(openFileSelect)) insertLocal(view, attach, effect.value.mode, effect.value.position)
        }
      }
    }),
    EditorView.domEventHandlers({
      paste(event, view) {
        const image = Array.from(event.clipboardData?.files ?? []).find(file => file.type.startsWith('image/'))
        if (!image) return false
        event.preventDefault()
        const { from, to } = view.state.selection.main
        insertLocal(view, attach, image, from, to)
        return true
      },
      mousedown(event, view) {
        if (!id || !hasPrimaryModifier(event)) return false
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos == null) return false
        let node = syntaxTree(view.state).resolveInner(pos, 1)
        while (node.parent && node.name !== 'Link' && node.name !== 'Image') node = node.parent
        const url = node.getChild('URL')
        const href = url ? view.state.sliceDoc(url.from, url.to) : referenceHref(view.state, node)
        const path = href && localPath(href)
        if (!path) return false
        event.preventDefault()
        open(path)
        return true
      },
    }),
  ]
}
