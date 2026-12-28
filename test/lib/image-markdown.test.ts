import { describe, expect, it } from 'vitest'
import { imageAlt, withImageAlt } from '@/lib/editor/image-markdown'

describe('image editing', () => {
  it('edits a wiki alias without duplicating the embed marker or changing the path', () => {
    const source = '![[assets/Logo 1.png]]'
    const changed = withImageAlt(source, 'New logo')
    expect(changed).toBe('![[assets/Logo 1.png|New logo]]')
    expect(imageAlt(changed)).toBe('New logo')
    expect(withImageAlt(changed, '')).toBe(source)
  })

  it('round-trips brackets and backslashes without rewriting the Markdown destination or title', () => {
    const source = '![](assets/Logo%201.png "Title ]( here")'
    const alt = 'Logo [A] \\ B'
    const changed = withImageAlt(source, alt)
    expect(changed).toBe('![Logo \\[A\\] \\\\ B](assets/Logo%201.png "Title ]( here")')
    expect(imageAlt(changed)).toBe(alt)
    expect(withImageAlt(changed, '')).toBe(source)
  })
})

it.each(['![hero]', '![hero][]', '![old][hero]'])('keeps the reference when editing %s', source => {
  expect(withImageAlt(source, 'New')).toBe('![New][hero]')
})
