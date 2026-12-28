import { useEffect, useRef, useState } from 'react'
import { ImageUp, Loader2, Trash2 } from '@/components/icons'
import { Skeleton } from '@/components/ui/skeleton'
import { PictureError, pictureTypes, preparePicture } from '@/lib/profile/picture'
import { getUserFallback, getWorkspaceFallback } from '@/lib/workspace/display'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
  Avatar,
  AvatarImage,
  AvatarFallback,
} from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

type Props = {
  inputId: string
  workspaceId?: string
  userId?: string
  email?: string | null
  name: string
  handle: string
  image: string | File | null
  loading?: boolean
  saving: boolean
  processing: boolean
  confirmRemoval?: boolean
  onChange: (image: File | null) => void
  onProcessingChange: (processing: boolean) => void
}

export function ProfileImageControls({
  inputId, workspaceId, userId, email, name, handle, image, loading, saving, processing,
  confirmRemoval = false, onChange, onProcessingChange,
}: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string>()
  const [preview, setPreview] = useState<string>()
  const [dragging, setDragging] = useState(false)
  const uploadLabel = workspaceId ? 'Upload workspace picture' : 'Upload profile picture'
  const locked = saving || processing
  const errorDescription = error ? inputId + '-error' : undefined

  useEffect(() => {
    if (!(image instanceof File)) return
    const url = URL.createObjectURL(image)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [image])

  if (loading) return <Skeleton className="size-9 rounded-full" />

  const remove = (
    <Button
      type="button"
      aria-label="Remove picture"
      className="text-muted-foreground hover:text-foreground"
      size="icon-sm"
      variant="ghost"
      disabled={locked}
      onClick={() => {
        setError(undefined)
        if (!confirmRemoval) onChange(null)
      }}
    >
      <Trash2 aria-hidden="true" />
    </Button>
  )

  async function upload(file: File) {
    if (locked) return
    setError(undefined)
    onProcessingChange(true)
    try {
      onChange(await preparePicture(file))
    } catch (cause) {
      setError(cause instanceof PictureError
        ? cause.message : 'This picture could not be read. Try another image.')
    } finally {
      onProcessingChange(false)
    }
  }

  return (
    <AlertDialog>
      <TooltipProvider>
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  aria-label={uploadLabel}
                  aria-busy={processing}
                  aria-invalid={Boolean(error)}
                  aria-errormessage={errorDescription}
                  aria-describedby={errorDescription}
                  className={`group/picture relative size-9 border-0 p-0 hover:bg-transparent ${workspaceId ? 'rounded-md' : 'rounded-full'}`}
                  size="icon"
                  variant="ghost"
                  disabled={locked}
                  data-active={dragging || processing}
                  onClick={() => input.current?.click()}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = locked ? 'none' : 'copy'
                    if (!locked) setDragging(true)
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => {
                    if (!event.dataTransfer.types.includes('Files')) return
                    event.preventDefault()
                    setDragging(false)
                    if (locked) return
                    const files = event.dataTransfer.files
                    if (files.length !== 1) {
                      setError('Choose one picture at a time.')
                      return
                    }
                    void upload(files[0])
                  }}
                >
                  <Avatar
                    className="pointer-events-none overflow-hidden"
                    size="md"
                    seed={workspaceId ?? userId}
                    shape={workspaceId ? 'square' : 'round'}
                    tone={workspaceId ? 'muted' : 'default'}
                  >
                    <AvatarImage alt={name || 'Avatar'} src={image instanceof File ? preview : image ?? undefined} draggable={false} />
                    <AvatarFallback>
                      {workspaceId ? getWorkspaceFallback(name) : getUserFallback({ email, handle, name })}
                    </AvatarFallback>
                    <span
                      data-slot="profile-picture-overlay"
                      className="absolute inset-0 z-20 grid place-items-center bg-background/80 text-foreground opacity-0 transition-opacity group-hover/picture:opacity-100 group-focus-visible/picture:opacity-100 group-data-[active=true]/picture:opacity-100"
                    >
                      {processing ? (
                        <Loader2 aria-hidden="true" className="animate-spin" />
                      ) : (
                        <ImageUp aria-hidden="true" className="size-4" />
                      )}
                    </span>
                  </Avatar>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Upload or drop a picture</TooltipContent>
            </Tooltip>
            <input
              id={inputId}
              ref={input}
              type="file"
              accept={pictureTypes.join(',')}
              aria-label={uploadLabel}
              className="hidden"
              disabled={locked}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void upload(file)
              }}
            />
            {image ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  {confirmRemoval ? (
                    <AlertDialogTrigger asChild>{remove}</AlertDialogTrigger>
                  ) : (
                    remove
                  )}
                </TooltipTrigger>
                <TooltipContent>Remove picture</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          <FieldError id={errorDescription}>{error}</FieldError>
        </div>
      </TooltipProvider>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove picture?</AlertDialogTitle>
          <AlertDialogDescription>
            {workspaceId
              ? 'The workspace will use its default avatar.'
              : 'Your picture will be replaced with your default avatar.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={locked}
            onClick={() => onChange(null)}
          >
            Remove picture
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
