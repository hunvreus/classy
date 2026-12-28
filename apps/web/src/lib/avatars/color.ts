// Tailwind-inspired sRGB shades adjusted for at least 4.5:1 contrast.
// Keep the hue order stable so existing seeds retain their color family.
const dark = '#111827'
const white = '#ffffff'

export const avatarColors = [
  { backgroundColor: '#e6003e', color: white },
  { backgroundColor: '#cf4000', color: white },
  { backgroundColor: '#fe9a00', color: dark },
  { backgroundColor: '#7ccf00', color: dark },
  { backgroundColor: '#00bc7d', color: dark },
  { backgroundColor: '#007e74', color: white },
  { backgroundColor: '#0079bf', color: white },
  { backgroundColor: '#155dfc', color: white },
  { backgroundColor: '#4f39f6', color: white },
  { backgroundColor: '#7f22fe', color: white },
  { backgroundColor: '#c800de', color: white },
  { backgroundColor: '#e10073', color: white },
] as const

export function getAvatarColor(seed: string) {
  let hash = 0
  for (const char of seed.trim().toLowerCase()) {
    hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  }
  return avatarColors[hash % avatarColors.length]
}
