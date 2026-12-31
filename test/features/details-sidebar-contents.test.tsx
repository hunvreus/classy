// @vitest-environment jsdom
import '../fixtures/editor'
import { EditorView } from '@codemirror/view'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SidebarProvider } from '@/components/ui/sidebar'
import { ContentsTab } from '@/features/workspace/details/details-sidebar-contents'
import { markdownEditor } from '@/features/workspace/editor/setup'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps the correct destination when identical headings move, then change', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const doc = '# Start\n\nText here\n\n## Same\n\n## Same'
  const editor = new EditorView({ doc, extensions: markdownEditor })
  const view = { current: editor }
  const menu = () => <ContentsTab view={view} content={editor.state.sliceDoc()} />
  try {
    const { rerender } = render(menu(), { wrapper: SidebarProvider })
    const second = screen.getAllByRole('button', { name: 'Same' })[1]
    for (const insert of ['x', '.', '\n\n', 'longer']) {
      editor.dispatch({ changes: { from: 11, insert } })
      rerender(menu())
      fireEvent.click(second)
      expect(editor.state.selection.main.head).toBe(editor.state.sliceDoc().lastIndexOf('## Same'))
    }
    editor.dispatch({ changes: { from: editor.state.doc.length, insert: ' label' } })
    rerender(menu())
    fireEvent.click(screen.getByRole('button', { name: 'Same label' }))
    expect(editor.state.selection.main.head).toBe(editor.state.sliceDoc().indexOf('## Same label'))
  } finally {
    editor.destroy()
  }
})
