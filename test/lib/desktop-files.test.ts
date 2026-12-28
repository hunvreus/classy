import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectFiles, openFile, revealLabel } from '@/features/workspace/local/files'
import { findInFolders } from '@/features/workspace/local/search-files'
import { desktopCommands } from '@/features/workspace/search-commands'
import { matchesShortcut, shortcutLabel, shortcuts } from '@/lib/editor/shortcuts'

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['MacIntel', 'Reveal in Finder', '⌘O', null],
  ['Win32', 'Show in File Explorer', 'Ctrl+O', 'Ctrl+Shift+O'],
  ['Linux x86_64', 'Open containing folder', 'Ctrl+O', 'Ctrl+Shift+O'],
])('uses the file manager and shortcut names for %s', (platform, reveal, file, folder) => {
  vi.stubGlobal('navigator', { platform })
  expect(revealLabel()).toBe(reveal)
  expect(shortcutLabel('preferences')).toBe(platform === 'MacIntel' ? '⌘,' : 'Ctrl+,')
  expect(shortcutLabel('openFile')).toBe(file)
  const pick = vi.fn()
  const commands = desktopCommands(pick, vi.fn()).filter(command => command.label.startsWith('Open'))
  expect(shortcuts.openFile.label).toBe(folder ? 'Open file…' : 'Open…')
  expect(commands.map(command => command.label)).toEqual(folder ? ['Open file…', 'Open folder…'] : ['Open…'])
  const shiftO = { key: 'O', shiftKey: true, metaKey: !folder, ctrlKey: !!folder } as KeyboardEvent
  expect(matchesShortcut(shiftO, 'openFolder')).toBe(!!folder)
  if (folder) expect(shortcutLabel('openFolder')).toBe(folder)
  else expect(commands[0].keywords).toContain('open folder')
  for (const command of commands) command.run()
  expect(pick.mock.calls).toEqual(folder ? [['file'], ['folder']] : [['file']])
})

const entry = { id: 'file-1', root: 'folder-1', folder: false, name: 'Draft.MARKDOWN' }

it.each([
  ['', 'Untitled.md'],
  ['![[Photo.png]]', 'Untitled.md'],
  ['---\nkey: value\n---\n# **Project** plan\n\nNotes', 'Project plan.md'],
  ['First *paragraph*\n\nNext one', 'First paragraph.md'],
  ['# Draft.MD', 'Draft.md'],
  ['# Journal.markdown', 'Journal.md'],
  ['# Notes / review: résumé?', 'Notes review_ résumé_.md'],
])('proposes a portable Markdown filename for %j', async (text, name) => {
  const postMessage = vi.fn().mockResolvedValue(null)
  await connectFiles({ postMessage }).saveNew(text)
  expect(postMessage).toHaveBeenCalledWith({ action: 'saveNew', text, name })
})

it('requests the full path by opaque ID only when needed', async () => {
  const path = '/Users/me/Documents/Draft.MARKDOWN'
  const postMessage = vi.fn().mockResolvedValueOnce([entry]).mockResolvedValueOnce(path)
  const disk = connectFiles({ postMessage })
  expect(await disk.list()).toEqual([entry])
  expect(postMessage).toHaveBeenCalledTimes(1)
  expect(await disk.path(entry.id)).toBe(path)
  expect(postMessage).toHaveBeenLastCalledWith({ action: 'path', id: entry.id })
})

it.each(['Notes.md', 'Notes.txt', 'Photo.png'])('reads native dates for %s without inferring unavailable dates', async name => {
  const dates = { createdAt: null, updatedAt: 1700000000000 }
  const postMessage = vi.fn().mockResolvedValue({ version: 'v1', bytes: btoa('content'), dates })
  const file = await openFile(connectFiles({ postMessage }), { ...entry, name })
  expect(file).toMatchObject({ updatedAt: '2023-11-14T22:13:20.000Z' })
  expect(file?.createdAt).toBeUndefined()
  expect(postMessage).toHaveBeenCalledOnce()
})

it('keeps the UTF-8 BOM, Windows line endings and disk version when editing Markdown', async () => {
  const text = '\uFEFF# Café\r\n\r\nSecond line\r\n'
  const postMessage = vi.fn()
    .mockResolvedValueOnce({ version: 'v1', bytes: Buffer.from(text).toString('base64') })
    .mockResolvedValueOnce({ entry, version: 'v2' })
  const disk = connectFiles({ postMessage })
  const opened = await openFile(disk, entry)
  if (!opened?.markdown || !opened.text) throw new Error('Expected editable Markdown')
  await disk.save('save', entry.id, opened.version, opened.text.toString())
  expect(postMessage).toHaveBeenLastCalledWith({
    action: 'save', id: entry.id, version: 'v1', text,
  })
})

it.each([
  ['invalid UTF-8', 'bad\xff'],
  ['a null byte', 'binary\0data'],
])('keeps files containing %s out of the editor', async (_, bytes) => {
  const disk = connectFiles({ postMessage: async () => ({ version: 'v1', bytes: btoa(bytes) }) })
  expect(await openFile(disk, entry)).toMatchObject({ text: null })
})

describe('local filename search', () => {
  const folder = { id: 'root', name: 'Projects', root: 'root', folder: true }
  const child = { ...folder, name: 'Research', id: 'sub' }
  const text = { ...entry, id: 'opaque', root: 'root' }
  const report = vi.fn()
  const signal = new AbortController().signal

  it('walks granted folders by name, preserving the path to a nested match', async () => {
    const children = vi.fn().mockResolvedValueOnce([child]).mockResolvedValueOnce([text])
    await findInFolders({ children }, [folder, entry], 'draft', signal, report)
    expect(children.mock.calls).toEqual([['root'], ['sub']])
    expect(report).toHaveBeenLastCalledWith({
      items: [{ entry: text, parents: [folder, child] }], busy: false, incomplete: false,
    })
    await findInFolders({ children: async () => [text] }, [folder], 'opaque', signal, report)
    expect(report).toHaveBeenLastCalledWith({ items: [], busy: false, incomplete: false })
  })

  it('matches contents of individual and nested text files without reading binary files', async () => {
    const textMatches = vi.fn(async () => ({ hits: ['opaque', 'nested'], incomplete: false }))
    const children = async () => [{ ...text, id: 'nested', name: 'Page.txt' }, { ...text, id: 'image', name: 'photo.png' }]
    await findInFolders({ children, textMatches }, [folder, text], 'body', signal, report)
    expect(textMatches).toHaveBeenCalledWith(['opaque', 'nested'], 'body')
    expect(report.mock.lastCall?.[0].items).toEqual([
      { entry: text, parents: [], content: true },
      { entry: { ...text, id: 'nested', name: 'Page.txt' }, parents: [folder], content: true },
    ])
  })

  it('keeps available matches if a folder cannot be read', async () => {
    const children = vi.fn().mockResolvedValueOnce([child, text]).mockRejectedValueOnce(new Error('unavailable'))
    await findInFolders({ children }, [folder], 'draft', signal, report)
    expect(report).toHaveBeenLastCalledWith({
      items: [{ entry: text, parents: [folder] }], busy: false, incomplete: true,
    })
  })

  it('stops after cancellation without starting queued folder reads or publishing stale results', async () => {
    const controller = new AbortController()
    const children = vi.fn(async () => {
      controller.abort()
      return [child, text]
    })
    const update = vi.fn()
    await findInFolders({ children }, [folder], 'draft', controller.signal, update)
    expect(children).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
  })

  it('bounds nested results and avoids reading more folders after the limit', async () => {
    const entries = Array.from({ length: 80 }, (_, i) => ({ ...text, id: String(i) }))
    const children = vi.fn(async () => [child, ...entries])
    await findInFolders({ children }, [folder], 'draft', signal, report)
    expect(children).toHaveBeenCalledOnce()
    expect(report.mock.lastCall?.[0].items).toHaveLength(50)
  })
})
