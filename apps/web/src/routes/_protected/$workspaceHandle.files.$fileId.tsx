import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_protected/$workspaceHandle/files/$fileId')({
  component: () => null,
})
