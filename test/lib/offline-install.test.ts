// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { editorReady, scheduleOfflineInstall } from '@/lib/offline/install'

const register = vi.fn(async (_script: string) => undefined)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { serviceWorker: { register } })
  register.mockClear()
  scheduleOfflineInstall()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('lets the editor paint before starting one full offline install', () => {
  editorReady()
  vi.advanceTimersToNextFrame()
  expect(register).not.toHaveBeenCalled()
  vi.advanceTimersToNextFrame()
  expect(register).toHaveBeenCalledWith('/sw.js')
  editorReady()
  window.dispatchEvent(new Event('pagehide'))
  vi.runAllTimers()
  expect(register).toHaveBeenCalledTimes(1)
})

it('installs on a page without an editor and ignores a later mount', () => {
  vi.advanceTimersByTime(3000)
  expect(register).toHaveBeenCalledWith('/sw.js')
  editorReady()
  vi.runAllTimers()
  expect(register).toHaveBeenCalledTimes(1)
})

it('starts on early departure even when animation frames are paused', () => {
  editorReady()
  window.dispatchEvent(new Event('pagehide'))
  expect(register).toHaveBeenCalledWith('/sw.js')
  vi.runAllTimers()
  expect(register).toHaveBeenCalledTimes(1)
})
