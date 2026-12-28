import { expect, it } from 'vitest'
import { avatarColors, getAvatarColor } from '@/lib/avatars/color'

it('assigns stable colors across account and workspace views', () => {
  expect(getAvatarColor(' Example ')).toBe(getAvatarColor('example'))
  const colors = Array.from({ length: 100 }, (_, i) => getAvatarColor('workspace-' + i))
  expect(new Set(colors)).toEqual(new Set(avatarColors))
})

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(offset => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

it.each(avatarColors)('keeps $color initials legible on $backgroundColor', ({ backgroundColor, color }) => {
  const a = luminance(backgroundColor)
  const b = luminance(color)
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5)
})
