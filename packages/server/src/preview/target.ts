import { isIP } from 'node:net'

import type { PublicUrlResolution } from '@/server/url'

export function previewTarget({ addresses, hostname }: PublicUrlResolution) {
  // Pin the validated address on Node so a second lookup cannot change the destination.
  const address = addresses[0]
  return { hostname: address, family: isIP(address) || undefined, servername: hostname }
}
