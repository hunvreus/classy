// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { markPerf, measurePerf } from '@/lib/perf'

describe('perf helper', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    performance.clearMarks()
    performance.clearMeasures()
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does nothing by default', () => {
    markPerf('workspace.note.select', { noteId: 'note_1' })

    expect(console.info).not.toHaveBeenCalled()
    expect(performance.getEntriesByName('classy:workspace.note.select')).toEqual([])
  })

  it('logs and measures when local perf debugging is enabled', () => {
    window.localStorage.setItem('classy-perf', '1')

    markPerf('workspace.note.select', { noteId: 'note_1' })
    measurePerf('workspace.note.editor-mounted', 'workspace.note.select', { noteId: 'note_1' })

    expect(console.info).toHaveBeenCalledTimes(2)
    expect(performance.getEntriesByName('classy:workspace.note.select')).toHaveLength(1)
    expect(performance.getEntriesByName('classy:workspace.note.editor-mounted')).toHaveLength(1)
    expect(performance.getEntriesByName('classy:workspace.note.select->workspace.note.editor-mounted')).toHaveLength(1)
  })

  it('can enable perf debugging for a browser session from the URL', () => {
    window.history.replaceState(null, '', '/settings?classy_perf=1')

    markPerf('settings.back-to-app', { href: '/demo' })

    expect(console.info).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem('classy-perf-session')).toBe('1')
  })

  it('can disable session perf debugging from the URL', () => {
    window.sessionStorage.setItem('classy-perf-session', '1')
    window.history.replaceState(null, '', '/settings?classy_perf=0')

    markPerf('settings.back-to-app', { href: '/demo' })

    expect(console.info).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem('classy-perf-session')).toBeNull()
  })
})
