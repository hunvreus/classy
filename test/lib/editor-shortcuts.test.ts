// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { editInline } from '@/lib/editor/inline-format'
import { matchesShortcut, shortcutLabel } from '@/lib/editor/shortcuts'

afterEach(() => vi.unstubAllGlobals())

it.each(['MacIntel', 'iPad', 'Win32', 'Linux'])('uses the platform modifier for commands on %s', platform => {
  vi.stubGlobal('navigator', { platform })
  const apple = platform === 'MacIntel' || platform === 'iPad'
  for (const [key, command] of [['n', 'newNote'], ['o', 'openFile'], ['s', 'saveFile']] as const) {
    expect(matchesShortcut(new KeyboardEvent('keydown', { key, metaKey: true }), command)).toBe(apple)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key, ctrlKey: true }), command)).toBe(!apple)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key, ctrlKey: true, metaKey: true }), command)).toBe(false)
  }
})

it('displays platform-specific shortcut hints', () => {
  expect(shortcutLabel('mode', true)).toBe('⌘⇧E')
  expect(shortcutLabel('mode', false)).toBe('Ctrl+Shift+E')
  expect(shortcutLabel('sidebar', true)).toBe('⌘\\')
  expect(shortcutLabel('details', true)).toBe('⌘⇧\\')
  expect(shortcutLabel('details', false)).toBe('Ctrl+Shift+\\')
  expect(shortcutLabel('exit', false)).toBe('Ctrl+Enter')
})

it('distinguishes the two panel shortcuts with either shifted key value', () => {
  for (const [platform, modifier] of [['MacIntel', { metaKey: true }], ['Linux', { ctrlKey: true }]] as const) {
    vi.stubGlobal('navigator', { platform })
    const left = new KeyboardEvent('keydown', { ...modifier, key: '\\' })
    expect(matchesShortcut(left, 'sidebar')).toBe(true)
    expect(matchesShortcut(left, 'details')).toBe(false)
    for (const key of ['|', '\\']) {
      const right = new KeyboardEvent('keydown', { ...modifier, key, shiftKey: true })
      expect(matchesShortcut(right, 'details')).toBe(true)
      expect(matchesShortcut(right, 'sidebar')).toBe(false)
    }
  }
})

it('does not turn an empty selection into a tilde fence', () => {
  expect(editInline(EditorState.create(), { from: 0, to: 0 }, 'strike', false)).toBeNull()
})
