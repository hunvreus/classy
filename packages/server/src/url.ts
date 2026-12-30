import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { ApiError } from '@/server/api-error'

export type PublicUrlResolution = {
  addresses: Array<string>
  hostname: string
  url: URL
}

export async function requirePublicUrl(input: string) {
  return (await resolvePublicUrl(input)).url.toString()
}

export async function resolvePublicUrl(input: string): Promise<PublicUrlResolution> {
  let url: URL

  try {
    url = new URL(input)
  } catch {
    throw new ApiError(400, 'Invalid url')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError(400, 'Invalid url')
  }

  const hostname = normalizeHostnameForAddressChecks(url.hostname)
  if (!hostname || isBlockedHostname(hostname)) {
    throw new ApiError(400, 'Invalid url')
  }

  const addresses = await resolveAddresses(hostname)
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
    throw new ApiError(400, 'Invalid url')
  }

  return { addresses, hostname, url }
}

function normalizeHostnameForAddressChecks(hostname: string) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1)
  }
  return hostname
}

async function resolveAddresses(hostname: string) {
  if (isIP(hostname)) {
    return [hostname]
  }

  try {
    const records = await lookup(hostname, { all: true, verbatim: true })
    return records.map((record) => record.address)
  } catch {
    throw new ApiError(400, 'Invalid url')
  }
}

function isBlockedHostname(hostname: string) {
  const normalized = hostname.toLowerCase()
  return normalized === 'localhost' || normalized.endsWith('.localhost')
}

function isBlockedAddress(address: string) {
  const version = isIP(address)

  if (version === 4) {
    return isBlockedIpv4(address)
  }

  if (version === 6) {
    return isBlockedIpv6(address)
  }

  return true
}

function isBlockedIpv4(address: string) {
  const parts = address.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true
  }

  const [a, b, c] = parts

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  )
}

function isBlockedIpv6(address: string) {
  if (address.includes('%') || isIP(address) !== 6) return true
  const host = new URL('http://[' + address + ']').hostname.slice(1, -1)
  const [first, second] = host.split(':').map((part) => parseInt(part || '0', 16))
  // Accept global unicast only, excluding special-use, transition and documentation prefixes.
  return (
    (first & 0xe000) !== 0x2000 ||
    (first === 0x2001 && (second < 0x200 || second === 0xdb8)) ||
    first === 0x2002 ||
    (first === 0x3fff && second < 0x1000)
  )
}
