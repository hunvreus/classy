const ROOM_PREFIX = 'notes/'

export function collabEndpoint(appUrl: string, override?: string) {
  const app = new URL(appUrl)
  if (app.protocol !== 'https:' && app.protocol !== 'http:') throw new Error('Invalid BETTER_AUTH_URL')
  app.protocol = app.protocol === 'https:' ? 'wss:' : 'ws:'
  if (!override?.trim()) return app.origin

  const socket = URL.parse(override)
  const local = (host: string) => host === 'localhost' || host === '[::1]' || host.startsWith('127.')
  if (!socket || (socket.protocol !== 'wss:' && socket.protocol !== 'ws:') ||
      (app.protocol === 'wss:' && socket.protocol !== 'wss:') ||
      (local(socket.hostname) && !local(app.hostname)) ||
      socket.username || socket.password || socket.search || socket.hash) {
    throw new Error('Invalid COLLAB_WS_URL for this app origin')
  }
  return socket.href.replace(/\/$/, '')
}

export function getRoomName(noteId: string) {
  return `${ROOM_PREFIX}${noteId}`
}

export function getNoteIdFromRoom(room: string) {
  if (!room.startsWith(ROOM_PREFIX)) {
    return null
  }

  const noteId = room.slice(ROOM_PREFIX.length)
  return noteId.length > 0 ? noteId : null
}
