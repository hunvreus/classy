import type { Note, NoteMetadata } from '@/lib/workspace/types'

export function noteMetadata(note: Note): NoteMetadata {
  const { content: _content, ...metadata } = note
  return metadata
}
