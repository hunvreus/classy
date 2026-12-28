import {
  FileArchive, FileAudio, FileCode, FileDoc, FileEmpty, FileImage, FilePdf,
  FilePresentation, FileSpreadsheet, FileText, FileVideo,
  type IconComponent,
} from '@/components/icons'
import { fileTypeByExtension, type FileKind } from '@/lib/workspace/file-types'

type FileIconProps = {
  className?: string
  contentType?: string | null
  extension?: string | null
  kind?: FileKind | 'file' | 'note' | null
  name?: string
}

const media = new Map<string, IconComponent>([
  ['image', FileImage],
  ['audio', FileAudio],
  ['video', FileVideo],
])

const byExtension = new Map<string, IconComponent>()

function register(icon: IconComponent, ...extensions: string[]) {
  for (const extension of extensions) byExtension.set(extension, icon)
}

register(FileText, 'md', 'markdown', 'mdown', 'txt', 'rtf', 'odt')
register(FileDoc, 'doc', 'docx')
register(FilePdf, 'pdf')
register(FileSpreadsheet, 'csv', 'tsv', 'xls', 'xlsx', 'ods')
register(FilePresentation, 'ppt', 'pptx', 'odp')

// Local folders can also contain formats that aren't workspace upload types.
register(FileImage, 'heic', 'heif', 'ico', 'tif', 'tiff')
register(FileAudio, 'aac', 'aif', 'aiff', 'opus', 'wma')
register(FileVideo, 'avi', 'm4v', 'mpeg', 'mpg', 'wmv')
register(FileArchive, 'zip', 'rar', '7z', 'bz2', 'gz', 'tar', 'tgz', 'xz')
register(FileCode, 'c', 'cpp', 'css', 'go', 'h', 'html', 'java', 'js', 'jsx', 'json', 'mjs', 'php',
  'py', 'rb', 'rs', 'sh', 'sql', 'swift', 'toml', 'ts', 'tsx', 'xml', 'yaml', 'yml')

const byMime = new Map<string, IconComponent>([
  ['application/zip', FileArchive],
  ['application/json', FileCode],
  ['text/markdown', FileText],
  ['text/rtf', FileText],
])
for (const [extension, type] of fileTypeByExtension) {
  const icon = media.get(type.kind) ?? byExtension.get(extension)
  if (icon) {
    byExtension.set(extension, icon)
    byMime.set(type.mimeType, icon)
  }
}

export function WorkspaceEntryIcon({ className, ...file }: FileIconProps) {
  const Icon = entryIcon(file)
  return <Icon className={className} />
}

export function entryIcon({ contentType, extension, kind, name = '' }: Omit<FileIconProps, 'className'>) {
  if (kind === 'note') return FileText

  const dot = name.lastIndexOf('.')
  const ext = (extension?.replace(/^\./, '') ?? (dot > 0 ? name.slice(dot + 1) : '')).toLowerCase()
  const mime = contentType?.split(';', 1)[0].trim().toLowerCase() ?? ''
  // Media metadata disambiguates containers such as audio/webm and video/webm.
  return media.get(kind ?? '') ?? media.get(mime.split('/')[0])
    ?? byExtension.get(ext) ?? byMime.get(mime) ?? FileEmpty
}
