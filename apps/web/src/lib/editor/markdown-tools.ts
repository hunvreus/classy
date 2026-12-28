import type { PropertyOptions } from './property-files'
import { Prec, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import type { MarkdownInlineFormat } from './inline-format'
import type { EmbedTarget } from './link-format'
import { toggleTask } from './live-blocks'
import { livePreview } from './live-preview'
import { indentMarkdownList, toggleMarkdownInline } from './markdown-commands'
import { footnotes } from './footnotes'
import { shortcuts } from './shortcuts'
import { slashCommandsWithTrigger } from './slash-commands'

const inlineShortcuts: MarkdownInlineFormat[] = ['bold', 'italic', 'code', 'strike']

export const markdownShortcuts = Prec.highest(
  keymap.of([
    ...inlineShortcuts.map(format => ({
      key: shortcuts[format].key,
      run: (view: EditorView) => toggleMarkdownInline(view, format),
    })),
    { key: shortcuts.task.key, run: view => toggleTask(view) },
    { key: 'Tab', run: (view) => indentMarkdownList(view, 'in') },
    { key: 'Shift-Tab', run: (view) => indentMarkdownList(view, 'out') },
  ]),
)

export type MarkdownExtras = {
  suggestions?: Extension
  files?: () => EmbedTarget[]
  folder?: string
  properties?: PropertyOptions
  previews?: Extension
}

type MarkdownOptions = MarkdownExtras & { visual: boolean; slashCommandsEnabled: boolean }

export function markdownTools({ visual, slashCommandsEnabled, suggestions = [], files, folder, properties, previews = [] }: MarkdownOptions) {
  // Suggestion keymaps must precede Visual list continuation at the same precedence.
  return [
    slashCommandsEnabled ? slashCommandsWithTrigger : [],
    suggestions,
    visual ? livePreview(files, folder, properties) : [],
    footnotes,
    markdownShortcuts,
    previews,
  ]
}
