import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { updateUserConfigForUser } from '@/server/profile/service'

const updateUserConfigBodySchema = z.object({
  config: z
    .object({
      appearance: z
        .object({
          theme: z.enum(['light', 'dark', 'system']).optional(),
        })
        .optional(),
      editor: z
        .object({
          textSize: z.enum(['sm', 'base', 'lg']).optional(),
          showStats: z.boolean().optional(),
          formattingToolbar: z.boolean().optional(),
          commentToolbar: z.boolean().optional(),
          slashCommands: z.boolean().optional(),
          previews: z
            .object({
              markdown: z.boolean().optional(),
              notes: z.boolean().optional(),
              files: z.boolean().optional(),
              links: z.boolean().optional(),
            })
            .optional(),
        })
        .optional(),
      creation: z
        .object({
          newFolderLocation: z.enum(['current', 'root']).optional(),
          newNoteLocation: z.enum(['current', 'root']).optional(),
        })
        .optional(),
      sidebar: z
        .object({
          workspaces: z
            .record(
              z.string(),
              z.object({
                sectionOrder: z.array(z.enum(['favorites', 'workspace'])).optional(),
                sections: z
                  .object({
                    favorites: z
                      .object({
                        sort: z.enum(['name', 'updated', 'created']).optional(),
                      })
                      .optional(),
                    workspace: z
                      .object({
                        sort: z.enum(['name', 'updated', 'created']).optional(),
                      })
                      .optional(),
                  })
                  .optional(),
                showFavorites: z.boolean().optional(),
                sort: z.enum(['name', 'updated', 'created']).optional(),
              }),
            )
            .optional(),
        })
        .optional(),
    })
    .strict(),
})

export const endpoint = defineEndpoint('/api/user/config', {
  PATCH: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, updateUserConfigBodySchema)
    return json(await updateUserConfigForUser(session.user.id, body.config))
  }),
})
