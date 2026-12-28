export function contentDisposition(fileName: string, contentType: string) {
  const inline = /^(image|audio|video)\//.test(contentType) || contentType === 'application/pdf'
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
  return (inline ? 'inline' : 'attachment') + '; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded
}
