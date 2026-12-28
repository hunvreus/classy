import type { ImportWarning } from '@classy/contracts/imports'
import type { ImportArtifact } from '@/lib/imports/api'

type Result = Pick<ImportArtifact, 'counts' | 'report'>

function explain(warning: ImportWarning) {
  const file = warning.path ? `“${warning.path}”` : 'This file'
  switch (warning.code) {
    case 'invalid_file':
    case 'capacity_exceeded':
      return `${file} was skipped. ${warning.message}`
    case 'unsupported_type':
      if (warning.path?.toLowerCase().endsWith('.zip')) {
        return `${file} was skipped. ZIP attachments aren’t supported.`
      }
      return `${file} was skipped because this file type isn’t supported.`
    case 'uploads_disabled':
      return `${file} was skipped because this workspace blocks uploads of this type.`
    case 'duplicate_path':
      return `${file} was skipped because another file has the same path.`
    case 'attachments_disabled':
      return `${file} was skipped because attachments were excluded from the import.`
    case 'unresolved_link':
      return `A link in ${file} points to a missing note.`
    case 'ambiguous_link':
      return `A link in ${file} matches more than one note.`
    default:
      return 'Check which files were added before trying again.'
  }
}

export function uploadFeedback({ counts, report }: Result, verb: 'Added' | 'Imported' = 'Added') {
  const { notes = 0, folders = 0, attachments = 0 } = counts
  const added: string[] = []
  if (notes) added.push(notes === 1 ? '1 note' : `${notes} notes`)
  if (folders) added.push(folders === 1 ? '1 folder' : `${folders} folders`)
  if (attachments) added.push(attachments === 1 ? '1 file' : `${attachments} files`)
  const warnings = report?.warnings ?? []
  const count = Math.max(counts.warnings ?? 0, warnings.length, counts.skipped ?? 0)
  const first = warnings[0]
  if (!added.length && count === 1 && verb === 'Added' && first?.code === 'unsupported_type' && first.path) {
    const zip = first.path.toLowerCase().endsWith('.zip')
    return {
      type: 'error' as const,
      title: `Couldn’t upload “${first.path}”`,
      description: zip
        ? 'ZIP attachments aren’t supported. Use Import for Markdown or Obsidian archives.'
        : 'This file type isn’t supported.',
    }
  }
  const empty = verb === 'Added' ? 'Upload failed' : 'Nothing imported'
  const title = added.length ? `${verb} ${added.join(', ')}.` : empty
  if (!count && added.length) return { type: 'success' as const, title }
  const type = added.length ? 'warning' as const : 'error' as const
  if (!first) return { type, title, description: 'Check the file types and workspace upload settings.' }
  const more = count > 1 ? ` Plus ${count - 1} more ${count === 2 ? 'warning' : 'warnings'}.` : ''
  return { type, title, description: explain(first) + more }
}
