// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import * as icons from '@/components/icons'
import { editorIcon } from '@/lib/editor/icon'

it('renders the same SVGs in CodeMirror and React', () => {
  const template = document.createElement('template')
  for (const [name, Icon] of Object.entries(icons)) {
    template.innerHTML = renderToStaticMarkup(<Icon className="size-4" />)
    expect(editorIcon(Icon, 'size-4').isEqualNode(template.content.firstElementChild), name).toBe(true)
  }
})
