import { closeHoverTooltips, hasHoverTooltips } from '@codemirror/view'
import { useEffect } from 'react'
import type { InlineRequest } from '@/lib/editor/inline-actions'
import { CodeLanguagePicker } from './code-language-picker'
import { FilePicker, type FilePickerOptions } from './file-picker'

export function InlineTools({
  request,
  close,
  files,
}: { files?: FilePickerOptions; request: InlineRequest | null; close: () => void }) {
  useEffect(() => {
    if (!request) return
    const { dom } = request.view
    dom.dataset.inlineTools = 'true'
    if (hasHoverTooltips(request.view.state)) request.view.dispatch({ effects: closeHoverTooltips })
    return () => {
      delete dom.dataset.inlineTools
    }
  }, [request])
  if (!request) return null
  if (request.kind === 'language') return <CodeLanguagePicker request={request} close={close} />
  return files && <FilePicker {...files} request={request} close={close} />
}
