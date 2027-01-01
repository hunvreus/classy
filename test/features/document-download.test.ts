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

it('renders Properties as text and embeds authorized wiki and Markdown images once', async () => {
  const load = vi.fn(async () => new Blob(['png'], { type: 'image/png' }))
  const resolve = vi.fn((href: string) => href === 'assets/A.png' ? {
    id: 'a', label: 'A.png', path: href, url: '', local: { revision: 0, load, open: () => {} },
  } : undefined)
  const source = [
    '\uFEFF---', 'stage: "<script>alert()</script>"', 'tags: [sample, draft]', '---', '# Heading', '',
    '![First](assets/A.png) and ![[assets/A.png|Second]]', '',
    '`![[private.png]]` and \\![[escaped.png]]', '', '~~~', '![[code.png]]', '~~~',
    '', '![[https://example.org/tracker.png|Remote]]',
  ].join('\r\n')
  const article = await renderDocument(source, resolve)
  expect(article.querySelector('script, h2, [src^="http"]')).toBeNull()
  expect(article.querySelector('h1')?.textContent).toBe('Heading')
  expect(Array.from(article.querySelectorAll('td'), n => n.textContent)).toEqual(['<script>alert()</script>', 'sample, draft'])
  expect(Array.from(article.querySelectorAll('img'), n => [n.alt, n.src.split(',')[0]])).toEqual([
    ['First', 'data:image/png;base64'], ['Second', 'data:image/png;base64'],
  ])
  expect(load).toHaveBeenCalledTimes(1)
  expect(article.textContent).toContain('Remote')
  expect(resolve.mock.calls.flat()).not.toContain('private.png')
  expect(resolve.mock.calls.flat()).not.toContain('escaped.png')
  expect(resolve.mock.calls.flat()).not.toContain('code.png')
})

it('keeps ambiguous prose and displays unsupported YAML without treating it as markup', async () => {
  const prose = await renderDocument('---\n\nAn introduction.\n\n---\n\nBody', () => undefined)
  expect(prose.querySelectorAll('hr')).toHaveLength(2)
  expect(prose.textContent).toContain('An introduction.')
  const source = '---\nitems: [<img src="https://example.org/image.png">\n---\n\nBody'
  const article = await renderDocument(source, () => undefined)
  expect(article.querySelector('pre')?.textContent).toContain('items: [<img')
  expect(article.querySelector('img')).toBeNull()
})
