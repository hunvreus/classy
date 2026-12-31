import { closeHoverTooltips, hasHoverTooltips } from '@codemirror/view'
import { useEffect } from 'react'
import { toast } from 'sonner'
import type { InlineRequest } from '@/lib/editor/inline-actions'
import type { FilePickerOptions } from './file-picker'
import { lazyTool } from './lazy-tool'

const CodeLanguagePicker = lazyTool(() => import('./code-language-picker').then(m => m.CodeLanguagePicker), PickerUnavailable, dismiss)
const FilePicker = lazyTool(() => import('./file-picker').then(m => m.FilePicker), PickerUnavailable, dismiss)

function dismiss({ close }: { close: () => void }) {
  close()
}

function PickerUnavailable({ close }: { close: () => void }) {
  useEffect(() => {
    close()
    toast.error('Couldn’t load the picker. Reload after your changes sync.')
  }, [close])
  return null
}

export function InlineTools({
  request,
  close,
  files,
}: { files?: FilePickerOptions; request: InlineRequest | null; close: () => void }) {
  useEffect(() => {
    if (!request) return
    const { view } = request.target
    const { dom } = view
    dom.dataset.inlineTools = 'true'
    if (hasHoverTooltips(view.state)) view.dispatch({ effects: closeHoverTooltips })
    return () => {
      delete dom.dataset.inlineTools
    }
  }, [request])
  if (!request) return null
  if (request.kind === 'language') return <CodeLanguagePicker request={request} close={close} />
  return files && <FilePicker {...files} request={request} close={close} />
}
