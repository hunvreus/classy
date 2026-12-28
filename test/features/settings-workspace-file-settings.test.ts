import { describe, expect, it } from 'vitest'

import {
  fileSettings,
  validateFilePath,
} from '@/features/settings/workspaces/file-settings'
import { normalizedFilePath } from '@/lib/workspace/file-path'
import { defaultAllowedFileCategories } from '@/lib/workspace/file-types'

describe('workspace settings file helpers', () => {
  it('normalizes missing workspace config to defaults', () => {
    expect(fileSettings({})).toEqual({
      allowed: defaultAllowedFileCategories,
      base: 'note-folder',
      linkPath: 'absolute',
      linkSyntax: 'wikilink',
      path: null,
    })
  })

  it('merges partial file category config over defaults', () => {
    expect(
      fileSettings({
        files: {
          allowed: { audio: false },
          base: 'workspace-root',
          path: 'assets',
        },
        links: { path: 'relative', syntax: 'markdown' },
      }),
    ).toEqual({
      allowed: {
        ...defaultAllowedFileCategories,
        audio: false,
      },
      base: 'workspace-root',
      linkPath: 'relative',
      linkSyntax: 'markdown',
      path: 'assets',
    })
  })

  it('validates relative slash-separated file paths', () => {
    expect(normalizedFilePath(' assets/images ')).toBe('assets/images')
    expect(validateFilePath('')).toBeNull()
    expect(validateFilePath('assets/images')).toBeNull()
    expect(validateFilePath('/assets')).toBe('Use a relative slash-separated path.')
    expect(validateFilePath('assets\\images')).toBe('Use a relative slash-separated path.')
    expect(validateFilePath('assets//images')).toBe('Path segments cannot be empty, . or ...')
    expect(validateFilePath('assets/../images')).toBe('Path segments cannot be empty, . or ...')
    expect(validateFilePath('assets/im:ages')).toBe('Path contains characters that cannot be used in folder names.')
    expect(validateFilePath('assets/ images')).toBe('Path contains characters that cannot be used in folder names.')
    expect(normalizedFilePath(' cafe\u0301 ')).toBe('café')
    expect(validateFilePath('é'.repeat(90))).toBeNull()
    expect(validateFilePath('é'.repeat(91))).toBe('Path contains characters that cannot be used in folder names.')
    const path = 'a'.repeat(180) + '/' + 'b'.repeat(59)
    expect(validateFilePath(path)).toBeNull()
    expect(validateFilePath(path + 'b')).toBe('Folder path is too long.')
  })

  it('compares file settings input by value', () => {
    const base = fileSettings({})
    expect(fileSettings({ files: { ...base, allowed: { ...base.allowed } } })).toEqual(base)
    expect(fileSettings({ files: { base: 'workspace-root' } })).not.toEqual(base)
    expect(fileSettings({ links: { path: 'relative' } })).not.toEqual(base)
    expect(fileSettings({ links: { syntax: 'markdown' } })).not.toEqual(base)
    expect(fileSettings({ files: { path: 'assets' } })).not.toEqual(base)
    expect(fileSettings({ files: { allowed: { video: !base.allowed.video } } })).not.toEqual(base)
  })

  it('compares allowed file categories by value', () => {
    const defaults = defaultAllowedFileCategories
    expect(fileSettings({ files: { allowed: { ...defaults } } }).allowed).toEqual(defaults)
    expect(fileSettings({ files: { allowed: { images: !defaults.images } } }).allowed).not.toEqual(defaults)
  })
})
