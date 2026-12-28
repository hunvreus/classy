// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { downloadFile } from '@/lib/files/download'
import { renderDocument } from '@/features/workspace/notes/document-download'

it('renders Markdown and drops scripts, dangerous links and unresolved remote images', async () => {
  const article = await renderDocument('# Title\n\n[link](javascript:alert)\n\n![Caption](https://example.org/tracker)\n\n<script>bad()</script>', () => undefined)
  expect(article.querySelector('h1')?.textContent).toBe('Title')
  expect(article.querySelector('script, [href], img')).toBeNull()
  expect(article.textContent).toContain('Caption')
})

it.each([['/api/workspaces/w/exports/e/content', ''], ['blob:example', 'Note.md']])(
  'downloads %s without replacing the current document',
  (href, name) => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      downloadFile(href, name || undefined)
      const anchor = click.mock.contexts[0] as HTMLAnchorElement
      expect(anchor.getAttribute('href')).toBe(href)
      expect(anchor.getAttribute('download')).toBe(name)
    } finally {
      click.mockRestore()
    }
  },
)
