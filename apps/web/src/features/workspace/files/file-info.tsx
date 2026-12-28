import { SidebarGroup, SidebarGroupContent } from '@/components/ui/sidebar'
import { DetailsGroupLabel } from '@/features/workspace/details/details-sidebar-shared'
import { markdownFilename } from '@classy/contracts/drive'
import type { FileAsset, Note } from '@/lib/workspace/types'

export function formatSize(bytes: number) {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
  let index = 0
  while (bytes >= 1000 && index < units.length - 1) {
    bytes /= 1000
    index++
  }
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: units[index],
    unitDisplay: index === 0 ? 'long' : 'short',
    maximumFractionDigits: 2,
  }).format(bytes)
}

type FileDetails = Pick<FileAsset, 'name' | 'path' | 'mimeType' | 'size' | 'createdAt' | 'updatedAt'>

export function MarkdownFileInfo({ note, folder, workspace }: { note: Note; folder: string; workspace: string }) {
  const name = markdownFilename(note.name, note.id)
  return <FileInfo workspace={workspace} file={{
    name,
    path: folder ? `${folder}/${name}` : name,
    mimeType: 'text/markdown',
    size: new Blob([note.content]).size,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  }} />
}

export function FileInfo({ file, workspace }: { file: FileDetails; workspace: string }) {
  const location = [workspace, ...file.path.split('/').slice(0, -1)].join(' / ')
  return <DocumentInfo file={file} location={location} />
}

export function DocumentInfo({ file, location }: {
  file: Pick<FileDetails, 'name' | 'mimeType' | 'size'> & Partial<Pick<FileDetails, 'createdAt' | 'updatedAt'>>
  location?: string
}) {
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const rows = [
    ['Name', file.name],
    ['Type', file.mimeType],
    ['Size', formatSize(file.size)],
    ['Location', location],
    ['Created', file.createdAt && date.format(new Date(file.createdAt))],
    ['Updated', file.updatedAt && date.format(new Date(file.updatedAt))],
  ]
  return (
    <SidebarGroup aria-label="File details" role="group">
      {rows.map(([label, value]) => value && (
        <div key={label} className="mb-2">
          <DetailsGroupLabel>{label}</DetailsGroupLabel>
          <SidebarGroupContent className="px-2 py-1 text-[13px] text-foreground wrap-anywhere">{value}</SidebarGroupContent>
        </div>
      ))}
    </SidebarGroup>
  )
}
