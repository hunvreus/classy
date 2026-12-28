// A download that expires or fails should never navigate away from the editor.
export function downloadFile(href: string, name = '') {
  const link = document.createElement('a')
  link.href = href
  link.download = name
  link.click()
}
