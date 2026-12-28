import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_protected/$workspaceHandle/folders/$folderId')({
  component: WorkspaceFolderPage,
})

function WorkspaceFolderPage() {
  // Marker route: the persistent workspace shell reads this route's params.
  return null
}
