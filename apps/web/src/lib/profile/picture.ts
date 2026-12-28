export class PictureError extends Error {}

export const pictureTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

export async function preparePicture(file: File): Promise<File> {
  if (!pictureTypes.includes(file.type)) throw new PictureError('Choose a PNG, JPEG, WebP or GIF picture.')
  if (file.type === 'image/gif' && file.size > 2 * 1024 * 1024) {
    throw new PictureError('Choose a GIF smaller than 2 MB.')
  }
  if (file.size > 5 * 1024 * 1024) throw new PictureError('Choose a picture smaller than 5 MB.')

  const bitmap = await createImageBitmap(file)
  try {
    // Keep animation after verifying that the browser can decode the GIF.
    if (file.type === 'image/gif') return file
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new PictureError('This browser could not prepare your picture.')
    const side = Math.min(bitmap.width, bitmap.height)
    for (const size of [256, 192, 128, 96]) {
      canvas.width = canvas.height = size
      context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size)
      for (const quality of [0.85, 0.7, 0.55]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
        if (!blob) break
        if (blob.size <= 48 * 1024) {
          return new File([blob], blob.type === 'image/png' ? 'picture.png' : 'picture.webp', { type: blob.type })
        }
        // Browsers without WebP encoding return PNG, which ignores quality.
        if (blob.type === 'image/png') break
      }
    }
    throw new PictureError('This picture is too large. Try another image.')
  } finally {
    bitmap.close()
  }
}
