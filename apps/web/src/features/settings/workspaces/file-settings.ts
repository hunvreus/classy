import type {
  FileBase,
  LinkPath,
  LinkSyntax,
  WorkspaceSettings,
} from '@/lib/workspace/api'
import {
  defaultAllowedFileCategories,
  type AllowedFileCategories,
} from '@/lib/workspace/file-types'
import { filePathIssue, normalizedFilePath } from '@/lib/workspace/file-path'

type FileSettingsInput = {
  allowed: AllowedFileCategories
  base: FileBase
  linkPath: LinkPath
  linkSyntax: LinkSyntax
  path: string | null
}

export function validateFilePath(path: string) {
  switch (filePathIssue(normalizedFilePath(path))) {
    case 'length': return 'Folder path is too long.'
    case 'relative': return 'Use a relative slash-separated path.'
    case 'empty': return 'Path segments cannot be empty, . or ...'
    case 'name': return 'Path contains characters that cannot be used in folder names.'
    case null: return null
  }
}

export function fileSettings(config: WorkspaceSettings['workspace']['config']): FileSettingsInput {
  const base = config.files?.base ?? 'note-folder'
  return {
    allowed: {
      ...defaultAllowedFileCategories,
      ...config.files?.allowed,
    },
    base,
    linkPath: config.links?.path ?? 'absolute',
    linkSyntax: config.links?.syntax ?? 'wikilink',
    path: config.files?.path ?? null,
  }
}
