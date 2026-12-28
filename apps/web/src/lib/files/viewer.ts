type Preview = { fileId: string } | { path: string }
const listeners = new Set<(preview: Preview) => void>()

export function openFilePreview(id: string) {
  for (const show of listeners) show({ fileId: id })
}

export function openNotePreview(path: string) {
  for (const show of listeners) show({ path })
}

// Let the workspace router handle navigation, including unsaved changes.
export function listenForPreviews(handle: string, navigate: (path: string) => void) {
  const show = (preview: Preview) => navigate('path' in preview ? preview.path : filePath(handle, preview.fileId))
  listeners.add(show)
  return () => { listeners.delete(show) }
}

export function filePath(handle: string, id: string) {
  return '/' + encodeURIComponent(handle) + '/files/' + encodeURIComponent(id)
}
