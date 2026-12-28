import { describe, expect, it } from 'vitest'

import { normalizeImportArtifact } from '@/server/imports/artifact'

describe('import artifact normalization', () => {
  it('requires archive import sources to receive one zip', async () => {
    await expect(normalizeImportArtifact('markdown', [new File(['note'], 'note.md')]))
      .rejects.toThrow('Upload a single zip file')
  })

  it('keeps archive import bytes and filename', async () => {
    const artifact = await normalizeImportArtifact('markdown', [new File(['zip'], 'Notes.zip')])

    expect(artifact.bytes.toString('utf8')).toBe('zip')
    expect(artifact.originalFileName).toBe('Notes.zip')
  })
})
