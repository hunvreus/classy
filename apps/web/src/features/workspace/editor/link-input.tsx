import { Combobox as Primitive } from '@base-ui/react/combobox'
import { headingLimit } from '@classy/contracts/link-target'
import type { EditorView } from '@codemirror/view'
import { parser } from '@lezer/markdown'
import { useEffect, useLayoutEffect, useMemo, useReducer, useState, type ReactNode, type RefObject } from 'react'
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxItem, ComboboxList, ComboboxSeparator } from '@/components/ui/combobox'
import { SearchField } from '@/components/search-field'
import type { TargetRange } from '@/lib/editor/inline-actions'
import type { LinkFormatOptions, WikilinkTarget } from '@/lib/editor/link-format'
import { isHeadingTarget, requestHeadings, searchHeadings, type HeadingChoice, type HeadingSearch, type HeadingSource } from '@/lib/editor/heading-search'
import {
  canHighlightFirst, headingShortcut, headingSuggestion, isNoteQuery, linkAction, linkSuggestions,
  suggestionDestination, type LinkSuggestion,
} from '@/lib/editor/link-suggestions'
import { enclosingMarkdownLink } from '@/lib/editor/markdown-format'

export type LinkOptions = { targets: () => WikilinkTarget[]; format: LinkFormatOptions; headings?: HeadingSource }

function documentUrls(doc: string) {
  const urls = new Set<string>()
  parser.parse(doc).iterate({
    enter(node) {
      if (node.name !== 'URL') return
      const url = doc.slice(node.from, node.to).replace(/^<|>$/g, '')
      if (/^https?:\/\//i.test(url)) urls.add(url)
    },
  })
  return [...urls]
}

export function LinkInput({ inputRef, anchor, options, view, range, draft, setDraft, submit, cancel, children }: {
  inputRef: RefObject<HTMLInputElement | null>
  anchor: RefObject<HTMLDivElement | null>
  options?: LinkOptions
  view: EditorView
  range: TargetRange
  draft: string
  setDraft: (value: string) => void
  submit: (url: string, wiki?: boolean) => void
  cancel: () => void
  children: (confirm: () => void, disabled: boolean) => ReactNode
}) {
  const doc = view.state.doc
  const targets = options?.targets()
  // Selecting a link also opens this field without moving focus out of the note.
  useLayoutEffect(() => {
    const input = inputRef.current
    if (input && document.activeElement !== input) input.scrollLeft = draft.includes('#') ? input.scrollWidth : 0
  }, [inputRef, draft])
  const [browsing, setBrowsing] = useState(false)
  const urls = useMemo(() => documentUrls(doc.toString()), [doc])
  const search = useMemo(() => options && targets && searchHeadings(
    draft, doc, targets, options.format.currentFolderPath, options.headings,
  ), [draft, doc, targets, options])
  const [loaded, setLoaded] = useState<{ search: HeadingSearch; items: HeadingChoice[]; error?: string }>()
  useEffect(() => {
    if (search?.load) return requestHeadings(search, (items, error) => setLoaded({ search, items, error }))
  }, [search])
  const result = loaded?.search === search ? loaded : undefined
  const pending = !!search?.load && !result
  const items = useMemo(() => {
    if (pending) return []
    if (search) return (result?.items ?? search.items).map(headingSuggestion)
    return linkSuggestions(targets ?? [], draft, {
      limit: headingLimit, source: options?.headings, folder: options?.format.currentFolderPath, browsing, urls,
    })
  }, [pending, search, result, targets, draft, options, browsing, urls])
  const empty = result?.error ?? (pending ? 'Loading headings…' : 'No matching headings')
  const [side, setSide] = useState<'top' | 'bottom'>('bottom')
  const [highlighted, setHighlighted] = useState<LinkSuggestion>()
  const active = highlighted && items.includes(highlighted) ? highlighted : undefined
  const value = draft.trim()
  const needsScope = browsing && !canHighlightFirst(items, value)
  // Base UI can carry a note's index over to “This note”. Reset only when
  // matches disappear so correcting a typo can highlight the first note again.
  const [noteList, resetNoteList] = useReducer((key: number) => key + 1, 0)
  useLayoutEffect(() => {
    if (needsScope) resetNoteList()
  }, [needsScope])
  const incomplete = value.startsWith('##') || (isHeadingTarget(value) && value.endsWith('#'))
  const disabled = pending || (!active && (!value || browsing || incomplete))

  function confirm() {
    if (disabled) return
    if (active) select(active)
    else submit(draft)
  }

  function showHeadings(query: string) {
    setHighlighted(undefined)
    setBrowsing(false)
    setDraft(query)
    inputRef.current?.focus()
  }

  function select(item: LinkSuggestion) {
    if (!options || !targets) return submit(item.label)
    const action = linkAction(item, targets, options.format)
    if (action.kind === 'browse') {
      setHighlighted(undefined)
      setBrowsing(action.browsing)
      inputRef.current?.focus()
      return
    }
    if (action.kind === 'query') return showHeadings(action.query)
    if (action.kind === 'url') return submit(action.label)
    const text = doc.toString()
    const existing = enclosingMarkdownLink(text, range.from, range.to)
    const wiki = existing?.wiki ?? (options.format.syntax === 'wikilink' && !/[\[\]|\r\n]/.test(text.slice(range.from, range.to)))
    const format: LinkFormatOptions = { ...options.format, syntax: wiki ? 'wikilink' : 'markdown' }
    submit(suggestionDestination(action, targets, format), wiki)
  }

  const rows = items.map(item => (
    <ComboboxItem key={item.id} value={item}
      onPointerDownCapture={event => {
        // Canceling pointerdown suppresses the click after a tap in WebKit.
        if (event.pointerType === 'touch') event.preventBaseUIHandler()
      }}
      // Keep the highlighted option while moving to the Set link button.
      onPointerLeave={event => event.preventBaseUIHandler()}
      className="shrink-0 items-start gap-1.5 pr-1.5 text-subtle-foreground [&>svg]:mt-0.5">
      <item.icon />
      <div className="min-w-0">
        <div className="truncate">{item.label}</div>
        {item.description && <div className="truncate text-xs text-muted-foreground">{item.description}</div>}
      </div>
    </ComboboxItem>
  ))
  const footer = items.at(-1)?.footer ? rows.pop() : null

  return (
    <Combobox<LinkSuggestion>
      items={items}
      filter={null}
      autoHighlight={!!search || (browsing && !needsScope)}
      onItemHighlighted={setHighlighted}
      onOpenChange={(open, details) => {
        if (!open) {
          if (browsing && details.reason === 'escape-key') details.cancel()
          setBrowsing(false)
          setHighlighted(undefined)
          return
        }
        const box = anchor.current?.getBoundingClientRect()
        if (!box) return
        const viewport = window.visualViewport
        const above = box.top - (viewport?.offsetTop ?? 0)
        const below = (viewport?.height ?? window.innerHeight) - above - box.height
        setSide(below < 240 && above > below ? 'top' : 'bottom')
      }}
      inputValue={draft}
      onInputValueChange={(value, details) => {
        // Closing suggestions resets the combobox filter. Keep the typed URL.
        if (details.reason !== 'input-change') return
        if (!isNoteQuery(value)) setBrowsing(false)
        setDraft(value)
      }}
      itemToStringLabel={item => item.label}
      itemToStringValue={item => item.id}
      onValueChange={(item, details) => {
        if (!item) return
        // The editor owns the destination. Choosing a scope must not fill or close the field.
        details.cancel()
        select(item)
      }}
    >
      <Primitive.InputGroup className="flex min-w-0 flex-1 items-center gap-0.5">
        <SearchField className="h-7! min-w-0 flex-1 rounded-md!">
          <Primitive.Input
            ref={inputRef}
            data-slot="input-group-control"
            className="min-w-0 flex-1 bg-transparent text-sm outline-hidden"
            aria-label="Link destination"
            placeholder={browsing ? 'Find a note' : 'Search, type # or paste a URL'}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                event.preventBaseUIHandler()
                confirm()
              } else if (event.key === '#' && targets && options) {
                const query = headingShortcut(active, value, targets, options.format)
                if (!query) return
                event.preventDefault()
                showHeadings(query)
              } else if (event.key === 'Escape' && event.currentTarget.getAttribute('aria-expanded') !== 'true') {
                event.preventDefault()
                cancel()
              }
            }}
          />
        </SearchField>
        {children(confirm, disabled)}
      </Primitive.InputGroup>
      <ComboboxContent key={browsing ? noteList : 'links'} side={side} anchor={anchor} finalFocus={false}
        className={'w-80 data-[chips=true]:min-w-0' + (search ? '' : ' data-empty:hidden')}>
        {search && <ComboboxEmpty>{empty}</ComboboxEmpty>}
        <ComboboxList className="flex max-h-[min(15rem,var(--available-height))] flex-col overflow-y-hidden">
          <div className="min-h-0 overflow-y-auto overscroll-contain scrollbar scrollbar-thin">{rows}</div>
          {footer && rows.length > 0 && <ComboboxSeparator className="shrink-0" />}
          {footer}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
