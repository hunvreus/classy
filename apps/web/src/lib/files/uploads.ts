import { deleteFile, reserveNoteFile, uploadReservedFile } from '@/lib/files/api'
import { protectPendingWork } from '@/lib/pending-work'
import { HttpError } from '@/lib/http'
import { accountId } from '@/lib/offline/storage'

type UploadNoteFileInput = {
  file: File
  noteId: string
  workspaceId: string
}

export async function uploadNoteFile(input: UploadNoteFileInput) {
  const owner = accountId() ?? undefined
  const release = protectPendingWork('upload')
  try {
    const reserved = await reserveNoteFile({ ...input, owner })
    try {
      const ready = await uploadReservedFile(input.workspaceId, reserved.id, input.file, owner)
      // Only the reservation knows the path relative to this note.
      return ready.path === reserved.path ? { ...ready, href: reserved.href } : ready
    } catch (error) {
      // A lost response can follow a successful upload. Leave uncertain
      // reservations to the server's state-checked cleanup job.
      if (error instanceof HttpError && [400, 413, 415, 422].includes(error.status)) {
        await deleteFile(input.workspaceId, reserved.id, owner).catch(() => undefined)
      }
      throw error
    }
  } finally {
    release()
  }
}
