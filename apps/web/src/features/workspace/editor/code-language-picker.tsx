import { useLayoutEffect, useRef } from 'react'
import { languages } from '@codemirror/language-data'
import { Combobox as Primitive } from '@base-ui/react/combobox'
import { SearchField } from '@/components/search-field'
import {
  Combobox,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
} from '@/components/ui/combobox'
import { applyInline, type InlineRequest } from '@/lib/editor/inline-actions'

const choices = [
  { name: 'Plain text', token: '', alias: [] },
  ...languages
    .flatMap(({ name, alias }) => {
      const token = !/\s/.test(name) ? name.toLowerCase() : alias.find((value) => !/\s/.test(value))
      return token ? [{ name, token, alias }] : []
    })
    .sort((a, b) => a.name.localeCompare(b.name)),
]

export function CodeLanguagePicker({
  request,
  close,
}: {
  request: Extract<InlineRequest, { kind: 'language' }>
  close: () => void
}) {
  const anchor = useRef(request.anchor)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const current = choices.find((choice) => choice.name === request.label) ?? null
  useLayoutEffect(() => {
    const button = request.anchor
    button.setAttribute('aria-expanded', 'true')
    const frame = requestAnimationFrame(() => {
      const selected = list.current?.querySelector('[aria-selected="true"]')
      if (selected && list.current) {
        const row = selected.getBoundingClientRect()
        const box = list.current.getBoundingClientRect()
        list.current.scrollTop += row.top - box.top - (box.height - row.height) / 2
      }
    })
    return () => {
      cancelAnimationFrame(frame)
      button.setAttribute('aria-expanded', 'false')
    }
  }, [request.anchor])

  function select(token: string) {
    const { view, from } = request.target
    if (applyInline(request.target, token)) {
      const line = view.state.doc.lineAt(from)
      if (line.number < view.state.doc.lines)
        view.dispatch({ selection: { anchor: view.state.doc.line(line.number + 1).from } })
      view.focus()
    }
    close()
  }
  return (
    <Combobox
      items={choices}
      value={current}
      itemToStringLabel={(item) => item.name}
      itemToStringValue={(item) => item.token}
      filter={(item, query) =>
        [item.name, ...item.alias].some((name) => name.toLowerCase().includes(query.trim().toLowerCase()))
      }
      autoHighlight
      defaultOpen
      onOpenChange={(open, details) => {
        if (open) return
        if (details.reason === 'escape-key') anchor.current.focus()
        close()
      }}
      onValueChange={(item) => {
        if (item) select(item.token)
      }}
    >
      <ComboboxContent
        anchor={anchor}
        align="end"
        initialFocus={search}
        finalFocus={false}
        className="w-60 max-w-[calc(100vw-1rem)]"
        aria-label="Code language"
      >
        <SearchField className="w-auto">
          <Primitive.Input
            ref={search}
            data-slot="input-group-control"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            aria-label="Search languages"
            placeholder="Search languages…"
          />
        </SearchField>
        <ComboboxEmpty>No matching languages</ComboboxEmpty>
        <ComboboxList ref={list}>
          {(item: (typeof choices)[number]) => (
            <ComboboxItem key={item.name} value={item}>
              {item.name}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
