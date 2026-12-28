export type ImportWarning = {
  code?: 'invalid_file' | 'capacity_exceeded' | 'unsupported_type' | 'uploads_disabled' | 'duplicate_path' | 'attachments_disabled' | 'unresolved_link' | 'ambiguous_link'
  message: string
  path?: string
}

export function skippedFiles(warnings: ImportWarning[]) {
  return warnings.filter(({ code }) => code !== 'ambiguous_link' && code !== 'unresolved_link').length
}
