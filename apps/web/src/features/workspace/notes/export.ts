import { toast } from 'sonner'

export function copyHeadingLink(path: string, slug: string) {
  const url = new URL(path, window.location.origin)
  url.hash = slug
  void copyToClipboard(url.href, 'Link copied.')
}

export async function copyToClipboard(value: string, successMessage: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast.success(successMessage)
  } catch {
    toast.error('Unable to copy.')
  }
}
