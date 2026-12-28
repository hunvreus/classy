import { marked } from 'marked'
import sanitizeHtml from 'sanitize-html'

import { renderExportHtmlDocument } from '@/lib/export-html-shared'

const allowedTags = [
  'a',
  'blockquote',
  'br',
  'code',
  'del',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'img',
  'li',
  'ol',
  'p',
  'pre',
  'strong',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'ul',
]

export function renderMarkdownHtml(content: string, audience: 'export' | 'public' = 'export') {
  const output = marked.parse(content, { async: false })
  return sanitizeExportHtml(typeof output === 'string' ? output : '', audience)
}

export function renderNoteHtml(name: string, content: string) {
  return renderExportHtmlDocument(name, renderMarkdownHtml(content))
}

function sanitizeExportHtml(value: string, audience: 'export' | 'public') {
  return sanitizeHtml(value, {
    // Anonymous readers must not fetch embedded trackers or private attachments.
    allowedTags: audience === 'public' ? allowedTags.filter(tag => tag !== 'img') : allowedTags,
    transformTags: audience === 'public' ? { a: sanitizeHtml.simpleTransform('a', { rel: 'noreferrer noopener' }) } : {},
    allowedAttributes: {
      a: audience === 'public' ? ['href', 'title', 'rel'] : ['href', 'title'],
      img: ['src', 'alt', 'title'],
      td: ['align'],
      th: ['align'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'data'],
    },
    allowProtocolRelative: false,
  })
}
