import { Text } from '@codemirror/state'
import { expect, it, vi } from 'vitest'
import { documentHeadings } from '@/lib/editor/headings'
import { requestHeadings, searchHeadings, workspaceHeadings } from '@/lib/editor/heading-search'
import { canHighlightFirst, headingShortcut, isNoteQuery, linkSuggestions } from '@/lib/editor/link-suggestions'
import { headingLimit } from '@classy/contracts/link-target'
import { formatHeadingLink, headingDestination, headingQuery, resolveEditorLink, type WikilinkTarget } from '@/lib/editor/link-format'
import { formatLink, selectedLinkUrl } from '@/lib/editor/markdown-format'

const doc = Text.of(['# Local changes', '', '## Setup', '## Setup'])
const here: WikilinkTarget = { kind: 'note', label: 'Here', path: 'Notes', id: 'this', description: '', url: '/space/notes/this' }
const page: WikilinkTarget = { ...here, label: 'Basecoat MCP', id: 'other', url: '/space/notes/other' }
const targets = [here, page]
const wiki = { syntax: 'wikilink', path: 'relative', currentFolderPath: 'Notes' } as const

it('offers only the heading alias and keeps semicolons readable in wikilinks', () => {
  const note = { ...page, label: 'June; July' }
  const cached = () => documentHeadings('# [[Folder/| | | --- | --- | Data|June; July]]')
  const search = searchHeadings('June; July#', doc, [note], 'Notes', { ...workspaceHeadings('space', here.id), cached })!
  expect(search.items.map(item => item.label)).toEqual(['June; July'])
  expect(formatHeadingLink(search.items[0], [note], wiki)).toBe('[[June; July#June; July]]')
  expect(headingDestination(search.items[0], [note], { ...wiki, syntax: 'markdown' })).toBe('June%3B%20July#june-july')
})

it('keeps one heading command after a full list without replacing a link suggestion', () => {
  const settings = { source: workspaceHeadings('space', here.id), limit: 1, browsing: false }
  const choices = linkSuggestions(targets, 'base', settings)
  expect(choices).toMatchObject([
    { kind: 'entry', target: page },
    { kind: 'browse', label: 'Link to heading…', footer: true },
  ])
  expect(linkSuggestions(targets, 'https://example.org', settings)).toEqual([])
  expect(linkSuggestions(targets, 'none', settings)).toEqual([])
  expect(linkSuggestions(targets, '', { ...settings, source: undefined })).toMatchObject([{ kind: 'entry' }])
})

it('offers the live note once, workspace search and only other notes when browsing headings', () => {
  const file = { ...page, id: 'file', kind: 'file' as const, label: 'Basecoat.pdf' }
  const settings = { source: workspaceHeadings('space', here.id), limit: 1, browsing: true, urls: ['https://basecoat.com'] }
  const notes = [file, here, page]
  expect(linkSuggestions(notes, '', settings)).toMatchObject([
    { kind: 'scope', label: 'This note', query: '#' },
    { kind: 'scope', label: 'Search workspace', query: '##' },
    { kind: 'outline', target: page },
    { kind: 'back', label: 'Back to links' },
  ])
  expect(linkSuggestions(notes, 'base', settings)[0]).toMatchObject({ kind: 'outline', target: page })
})

it('puts the resolved note before a newer duplicate and still accepts an explicit alternative', () => {
  const newer = { ...page, id: 'archive', path: 'Archive', updatedAt: '2026-01-01' }
  const notes = [newer, ...targets]
  for (const browsing of [true, false]) {
    const items = linkSuggestions(notes, page.label, { folder: 'Notes', limit: 2, browsing })
    expect(items[0]).toMatchObject({ target: page })
    expect(headingShortcut(items[0], page.label, notes, wiki)).toBeUndefined()
    expect(headingShortcut(items[1], page.label, notes, wiki)).toBe('../Archive/Basecoat MCP#')
  }
})

it('keeps heading navigation available for resolved paths and invalidates renamed targets', () => {
  const settings = { source: workspaceHeadings('space', here.id), folder: 'Home', limit: 1, browsing: false }
  for (const input of ['Notes/Basecoat MCP', '../Notes/Basecoat%20MCP.md', '/Notes/Basecoat%20MCP']) {
    expect(linkSuggestions(targets, input, settings)).toMatchObject([{ kind: 'entry', target: page }, { kind: 'browse' }])
    expect(linkSuggestions(targets, input, { ...settings, browsing: true })[0]).toMatchObject({ kind: 'outline', target: page })
  }
  const renamed = [here, { ...page, label: 'New name' }]
  expect(linkSuggestions(renamed, 'Notes/Basecoat MCP', settings)).toEqual([])
  expect(linkSuggestions(renamed, 'Notes/New name', settings)[0]).toMatchObject({ target: renamed[1] })
})

it('requires an explicit scope for missed searches and recognizes external destinations with fragments', () => {
  const settings = { limit: 8, browsing: true }
  expect(canHighlightFirst(linkSuggestions(targets, '', settings), '')).toBe(true)
  expect(canHighlightFirst(linkSuggestions(targets, 'base', settings), 'base')).toBe(true)
  expect(canHighlightFirst(linkSuggestions(targets, 'missing', settings), 'missing')).toBe(false)
  for (const url of ['https://example.org/page#setup', ' https://example.org/a#b', '//example.org', 'mailto:user@example.org']) {
    expect(isNoteQuery(url)).toBe(false)
    expect(searchHeadings(url, doc, targets)).toBeUndefined()
  }
})

it('suggests current headings immediately and resolves duplicate targets from both syntaxes', () => {
  const search = searchHeadings('#set', doc, targets)!
  expect(search.load).toBeUndefined()
  expect(search.items).toHaveLength(2)
  expect(formatHeadingLink(search.items[0], targets, wiki)).toBe('[[#Setup]]')
  expect(formatHeadingLink(search.items[1], targets, wiki)).toBe('[[#setup-1]]')
  expect(formatHeadingLink(search.items[1], targets, { ...wiki, syntax: 'markdown' })).toBe('[Setup](#setup-1)')
  expect(resolveEditorLink(targets, '#setup-1', 'Notes', here.id)?.url).toBe('/space/notes/this#setup-1')
})

it('looks up only the selected note and keeps the anchor separate from its label and encoded path', async () => {
  const read = vi.fn(async () => documentHeadings('## Getting started'))
  const source = { ...workspaceHeadings('space', here.id), read }
  const search = searchHeadings('Basecoat MCP#start', doc, targets, 'Notes', source)!
  const [choice] = await search.load!(new AbortController().signal)
  expect(read).toHaveBeenCalledWith(page, expect.any(AbortSignal))
  expect(headingQuery(page, targets, { ...wiki, syntax: 'markdown' })).toEqual('Basecoat MCP#')
  const dest = headingDestination(choice, targets, wiki)
  expect(dest).toBe('Basecoat MCP#Getting started')
  expect(formatHeadingLink(choice, targets, { ...wiki, syntax: 'markdown' })).toBe('[Getting started](Basecoat%20MCP#getting-started)')
  const edited = formatLink('[[Elsewhere|Read]]', 12, 16, dest)!.changes[0].insert
  expect(edited).toBe('[[Basecoat MCP#Getting started|Read]]')
  expect(selectedLinkUrl(edited, edited.length - 6, edited.length - 2)).toBe(dest)
  expect(resolveEditorLink(targets, dest + '|Read', 'Notes')?.url).toBe('/space/notes/other#Getting%20started')
  expect(resolveEditorLink(targets, 'Basecoat%20MCP.md#getting-started', 'Notes')?.url).toBe('/space/notes/other#getting-started')
})

it('ranks exact heading text and slugs ahead of earlier partial matches before limiting results', () => {
  const doc = Text.of([...Array.from({ length: 18 }, (_, i) => '# My budget ' + i), '# My budget', '# My budget'])
  expect(searchHeadings('#MY BuDget', doc, targets)?.items[0].heading.slug).toBe('my-budget')
  const matches = searchHeadings('#my-budget', doc, targets)!.items
  expect(matches).toHaveLength(headingLimit)
  expect(matches[0].heading.slug).toBe('my-budget')
  expect(searchHeadings('#my-budget-1', doc, targets)?.items[0].heading.slug).toBe('my-budget-1')
})

it('uses the live note and one workspace lookup even when local matches fill the menu', async () => {
  const notes = Array.from({ length: 1000 }, (_, i) => ({ ...page, id: String(i) }))
  const file = { ...page, kind: 'file' as const }
  const doc = Text.of(Array.from({ length: headingLimit }, (_, i) => '# Budget ' + i))
  const search = vi.fn(async () => [
    { id: notes.at(-1)!.id, heading: documentHeadings('# Budget')[0] },
    { id: here.id, heading: documentHeadings('# Stale Budget')[0] },
    { id: file.id, heading: documentHeadings('# File Budget')[0] },
    { id: 'removed', heading: documentHeadings('# Removed Budget')[0] },
    { id: notes[0].id, heading: documentHeadings('# Budget advanced')[0] },
  ])
  const source = { ...workspaceHeadings('space', here.id), search, read: vi.fn() }
  expect(searchHeadings('Here#', doc, targets, 'Notes', source)?.items[0].label).toBe('Budget 0')
  const result = searchHeadings('##Budget', doc, [file, here, ...notes], '', source)!
  const items = await result.load!(new AbortController().signal)
  expect(items[0]).toMatchObject({ label: 'Budget', target: notes.at(-1) })
  expect(items).toHaveLength(headingLimit)
  expect(items.map(item => item.label)).toContain('Budget advanced')
  expect(items.filter(item => item.target)).toHaveLength(2)
  expect(search).toHaveBeenCalledExactlyOnceWith('budget', expect.any(AbortSignal))
  expect(source.read).not.toHaveBeenCalled()
})

it('reuses a named outline synchronously until the target changes', async () => {
  const source = workspaceHeadings('space', here.id)
  const fetch = vi.fn(async () => Response.json({ items: [{ id: page.id, headings: documentHeadings('# Written') }] }))
  vi.stubGlobal('fetch', fetch)
  try {
    const first = searchHeadings('Basecoat MCP#', doc, targets, 'Notes', source)!
    expect((await first.load!(new AbortController().signal))[0].label).toBe('Written')
    const cached = searchHeadings('Basecoat MCP#W', doc, targets, 'Notes', source)!
    expect(cached.load).toBeUndefined()
    expect(cached.items[0].label).toBe('Written')
    expect(fetch).toHaveBeenCalledOnce()
    const changed = [{ ...page, updatedAt: 'later' }]
    expect(searchHeadings('Basecoat MCP#W', doc, changed, 'Notes', source)?.load).toBeDefined()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('cancels a superseded lookup and ignores a late response', async () => {
  vi.useFakeTimers()
  try {
    const load = vi.fn(async (_signal: AbortSignal) => [])
    const done = vi.fn()
    const cancel = requestHeadings({ items: [], load }, done)!
    vi.runAllTimers()
    cancel()
    expect(load.mock.calls[0][0].aborted).toBe(true)
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
