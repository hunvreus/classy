import { z } from 'zod'

export const workspaceConfigSchema = z.object({
  localSync: z.boolean().optional(),
  integrations: z.enum(['disabled', 'view', 'edit']).optional(),
  files: z.object({
    allowed: z.object({
      audio: z.boolean().optional(),
      documents: z.boolean().optional(),
      images: z.boolean().optional(),
      video: z.boolean().optional(),
    }).optional(),
    base: z.enum(['note-folder', 'workspace-root']).optional(),
    path: z.string().trim().max(240).nullable().optional(),
  }).optional(),
  links: z.object({
    path: z.enum(['absolute', 'relative', 'shortest']).optional(),
    syntax: z.enum(['markdown', 'wikilink']).optional(),
  }).optional(),
})

export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>
type FileSettings = NonNullable<WorkspaceConfig['files']>
type LinkSettings = NonNullable<WorkspaceConfig['links']>
export type FileBase = NonNullable<FileSettings['base']>
export type FileCategory = keyof NonNullable<FileSettings['allowed']>
export type LinkPath = NonNullable<LinkSettings['path']>
export type LinkSyntax = NonNullable<LinkSettings['syntax']>
