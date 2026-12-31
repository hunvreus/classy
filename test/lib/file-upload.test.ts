import { EditorState } from '@codemirror/state'
import { dropText, moveEmbed } from '@/lib/editor/file-drop'
import { describe, expect, it } from 'vitest'

import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { markdownForUploadedFile } from '@/lib/editor/file-uploads'
import {
  acceptValueForCategories,
  uploadPreflightError,
  type AllowedFileCategories,
} from '@/lib/workspace/file-types'

const allEnabled: AllowedFileCategories = {
  audio: true,
  documents: true,
  images: true,
  video: true,
}

describe('file upload formatting', () => {
  it('inserts embeddable images as wikilink embeds', () => {
    expect(markdownForUploadedFile('Screenshot 1.png', 'assets/Screenshot 1.png', 'assets/Screenshot 1.png', 'image/png')).toBe(
      '![[assets/Screenshot 1.png]]',
    )
  })

  it('inserts documents as wikilink links', () => {
    expect(markdownForUploadedFile('Spec.pdf', 'docs/Spec.pdf', 'docs/Spec.pdf', 'application/pdf')).toBe('[[docs/Spec.pdf]]')
  })

  it('preserves readable wikilink characters while encoding unsafe characters', () => {
    expect(markdownForUploadedFile('Budget #1.pdf', 'files/Budget #1.pdf', 'files/Budget #1.pdf', 'application/pdf')).toBe(
      '[[files/Budget %231.pdf]]',
    )
    expect(markdownForUploadedFile('Budget, Q1.pdf', 'files/Budget, Q1.pdf', 'files/Budget, Q1.pdf', 'application/pdf')).toBe(
      '[[files/Budget, Q1.pdf]]',
    )
  })

  it('formats uploaded files as markdown links when configured', () => {
    expect(
      markdownForUploadedFile('Budget #1.pdf', 'Budget #1.pdf', 'files/Budget #1.pdf', 'application/pdf', {
        path: 'relative',
        syntax: 'markdown',
      }),
    ).toBe('[Budget #1.pdf](Budget%20%231.pdf)')
  })
})

describe('upload preflight', () => {
  it('accepts enabled categories', () => {
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' })

    expect(uploadPreflightError(file, allEnabled)).toBeNull()
  })

  it('rejects disabled categories before upload', () => {
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' })

    expect(uploadPreflightError(file, { ...allEnabled, video: false })).toBe(
      'Video uploads are disabled for this workspace',
    )
  })

  it('rejects unsupported extensions before upload', () => {
    const file = new File(['x'], 'archive.zip', { type: 'application/zip' })

    expect(uploadPreflightError(file, allEnabled)).toBe('Unsupported file type: archive.zip')
  })

  it('builds file picker accept values from enabled categories', () => {
    expect(acceptValueForCategories({ audio: false, documents: false, images: true, video: false })).toBe(
      '.avif,.bmp,.gif,.jpeg,.jpg,.png,.svg,.webp',
    )
  })
})

describe('editor file drops', () => {
  const embed = '[![[Map.png|Trail map]]](Route.md)'
  function move(source: string, position: number) {
    const state = EditorState.create({ doc: source, extensions: [EditorState.lineSeparator.of('\n')] })
    const from = source.indexOf(embed)
    const changes = moveEmbed(state, { from, to: from + embed.length }, position)
    return changes ? state.update({ changes }).state.doc.toString() : source
  }

  it('moves the whole linked image without leaving a blank line', () => {
    const start = embed + '\nFirst\nLast'
    const end = 'First\nLast\n' + embed
    expect(move(start, start.length)).toBe(end)
    expect(move(end, 0)).toBe(start)
  })

  it.each(['\n', '\r\n'])('separates moved embeds from rendered rows with %j', eol => {
    const grid = ['| A | B |', '| --- | --- |', '| 1 | 2 |'].join(eol)
    const doc = [embed, 'Before', '', grid].join(eol)
    const state = EditorState.create({ doc, extensions: [markdownEditor, livePreview()] })
    const changes = moveEmbed(state, { from: 0, to: embed.length }, doc.length)
    const moved = state.update({ changes: changes!, userEvent: 'input.drop' }).state
    expect(moved.sliceDoc()).toBe(['Before', '', grid, '', embed].join(eol))
    const raw = EditorState.create({ doc, extensions: markdownEditor })
    expect(dropText(raw, raw.doc.length, embed)).toBe('\n' + embed)
  })

  it('leaves adjacent text intact and ignores drops onto the same embed', () => {
    const source = 'Before ' + embed + ' after\nLast'
    expect(move(source, source.length)).toBe('Before  after\nLast\n' + embed)
    expect(move(source, 8)).toBe(source)
    expect(move('First\n' + embed, 5)).toBe('First\n' + embed)
  })

  it('uses the empty target line and separates drops above and below text', () => {
    const state = EditorState.create({ doc: 'Here\n\nEnd' })
    expect(dropText(state, 0, embed)).toBe(embed + '\n')
    expect(dropText(state, 4, embed)).toBe('\n' + embed)
    expect(dropText(state, 5, embed)).toBe(embed)
  })
})
