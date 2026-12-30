import type { PublicUrlResolution } from '@/server/url'

export function previewTarget({ hostname }: PublicUrlResolution) {
  // Workers use fetch for node:https and derive the TLS name from the destination.
  return { hostname }
}
