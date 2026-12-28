import * as Y from 'yjs'

export const YJS_RANGE_START_ASSOC = 0
export const YJS_RANGE_END_ASSOC = -1

export function encodeYjsRelativePosition(position: Y.RelativePosition) {
  return bytesToBase64Url(Y.encodeRelativePosition(position))
}

function decodeYjsRelativePosition(value: string) {
  try {
    return Y.decodeRelativePosition(base64UrlToBytes(value))
  } catch {
    return null
  }
}

export function resolveYjsTextRange(
  ydoc: Y.Doc,
  ytext: Y.Text,
  anchorStart: string,
  anchorEnd: string,
  { allowCollapsed = false } = {},
) {
  const start = decodeYjsRelativePosition(anchorStart)
  const end = decodeYjsRelativePosition(anchorEnd)
  if (!start || !end) {
    return null
  }

  const absoluteStart = Y.createAbsolutePositionFromRelativePosition(start, ydoc)
  const absoluteEnd = Y.createAbsolutePositionFromRelativePosition(end, ydoc)
  if (!absoluteStart || !absoluteEnd || absoluteStart.type !== ytext || absoluteEnd.type !== ytext) {
    return null
  }

  const from = Math.min(absoluteStart.index, absoluteEnd.index)
  const to = Math.max(absoluteStart.index, absoluteEnd.index)
  if (!allowCollapsed && from === to) {
    return null
  }

  return { from, to }
}

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4 || 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }

  return bytes
}
