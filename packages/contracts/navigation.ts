import { z } from 'zod'

const key = z.string().trim().min(1)
export const visit = z.object({
  resourceId: key,
  resourceType: z.enum(['folder', 'note', 'workspace']),
  workspaceId: key,
})
export type Visit = z.infer<typeof visit>
export type WorkspaceTarget = { id: string, handle: string }
export type Landing = { href: string }
export type DefaultLanding = Landing & { target?: WorkspaceTarget }
export type RouteSession = {
  user: { id: string, name: string, email: string, handle: string | null, image: string | null }
}
export type PublicNotePageData = {
  title: string
  html: string
  accessLevel: 'view' | 'comment' | 'edit'
}
