import { Loader2 } from '@/components/icons'
import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FieldError } from '@/components/ui/field'
import { getHttpErrorDisplay, HttpError } from '@/lib/http'

type AddWorkspaceDialogProps = {
  disabled?: boolean
  open: boolean
  trigger?: ReactNode
  onCreate: (name: string, handle: string) => Promise<void>
  onOpenChange: (open: boolean) => void
}

export function AddWorkspaceDialog({
  disabled = false,
  open,
  trigger,
  onCreate,
  onOpenChange,
}: AddWorkspaceDialogProps) {
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [handle, setHandle] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [handleError, setHandleError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  function reset() {
    setName('')
    setHandle('')
    setNameError(null)
    setHandleError(null)
    setError(null)
  }

  async function submit() {
    const nextName = name.trim()
    const nextHandle = handle.trim().toLowerCase()
    setNameError(null)
    setHandleError(null)
    setError(null)

    if (!nextName) {
      setNameError('Name is required.')
      return
    }

    if (!nextHandle) {
      setHandleError('Handle is required.')
      return
    }

    if (!/^[a-z0-9](?:[a-z0-9-]{1,37}[a-z0-9])$/.test(nextHandle)) {
      setHandleError('Handle must be 3-39 chars, lowercase letters/digits, and optional dashes.')
      return
    }

    setSaving(true)
    try {
      await onCreate(nextName, nextHandle)
      reset()
      onOpenChange(false)
    } catch (createError) {
      if (createError instanceof HttpError && [400, 409].includes(createError.status) && /handle/i.test(createError.message)) {
        setHandleError(createError.message)
      } else {
        setError(getHttpErrorDisplay(createError).description)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen)
        if (!nextOpen) {
          reset()
        }
      }}
      open={open}
    >
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add workspace</DialogTitle>
          <DialogDescription>Create one workspace at a time. Name and handle are required.</DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (saving || disabled) {
              return
            }
            void submit()
          }}
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="workspace-name">Name</Label>
              <Input
                disabled={saving || disabled}
                aria-invalid={!!nameError}
                aria-describedby={nameError ? 'workspace-name-error' : undefined}
                id="workspace-name"
                onChange={(event) => {
                  setName(event.target.value)
                  if (nameError) {
                    setNameError(null)
                  }
                }}
                placeholder="Acme"
                value={name}
              />
              <FieldError id="workspace-name-error">{nameError}</FieldError>
            </div>

            <div className="space-y-2">
              <Label htmlFor="workspace-handle">Handle</Label>
              <Input
                disabled={saving || disabled}
                aria-invalid={!!handleError}
                aria-describedby={handleError ? 'workspace-handle-error' : undefined}
                id="workspace-handle"
                onChange={(event) => {
                  setHandle(event.target.value.toLowerCase())
                  if (handleError) {
                    setHandleError(null)
                  }
                }}
                placeholder="acme"
                value={handle}
              />
              <FieldError id="workspace-handle-error">{handleError}</FieldError>
            </div>
          </div>

          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={saving || disabled || !name.trim() || !handle.trim()} type="submit">
              Create workspace
              {saving ? <Loader2 data-icon="inline-end" className="ml-2 animate-spin" /> : null}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
