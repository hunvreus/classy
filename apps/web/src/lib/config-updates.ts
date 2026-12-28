import { useMemo } from 'react'
import { useMutation, useMutationState } from '@tanstack/react-query'
import { toast } from 'sonner'

import { getHttpErrorDisplay } from '@/lib/http'

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// A settings PATCH changes individual object fields. Arrays (such as the
// sidebar order) and nullable leaves (such as the upload path) replace.
export function mergeSettings<T extends object>(base: T, patch: T): T {
  const next = { ...base }
  for (const key of Object.keys(patch) as Array<keyof T>) {
    const value = patch[key]
    const previous = base[key]
    next[key] = record(previous) && record(value) ? mergeSettings(previous, value) : value
  }
  return next
}

const key = ['settings-patch'] as const

// The mutation cache survives navigation. Project outstanding edits over the
// latest read, so a refresh or an earlier response can't undo a later choice.
export function useConfigUpdates<T extends object>(
  id: string,
  saved: T,
  commit: (patch: T) => Promise<void>,
) {
  const pending = useMutationState({
    filters: { mutationKey: key, status: 'pending' },
    select: mutation => ({ id: mutation.options.mutationKey?.[1], patch: mutation.state.variables }),
  })
  const { mutate, mutateAsync } = useMutation({
    mutationKey: [...key, id],
    scope: { id },
    mutationFn: commit,
    onError: error => {
      const { description, requestId } = getHttpErrorDisplay(error)
      toast.error('Couldn’t save settings', {
        description: requestId ? `${description} Request ID: ${requestId}` : description,
      })
    },
  })
  const config = useMemo(() => pending.reduce((value, change) =>
    change.id === id ? mergeSettings(value, change.patch as T) : value, saved), [pending, saved, id])
  return { config, save: mutate, saveAsync: mutateAsync, saving: pending.some(change => change.id === id) }
}
