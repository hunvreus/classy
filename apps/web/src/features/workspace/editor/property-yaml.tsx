import { yamlLanguage } from '@codemirror/lang-yaml'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { ChevronDown, FileCode } from '@/components/icons'
import { Button } from '@/components/ui/button'

function highlight(source: string) {
  const parts: ReactNode[] = []
  let cursor = 0
  highlightTree(yamlLanguage.parser.parse(source), classHighlighter, (from, to, classes) => {
    parts.push(source.slice(cursor, from), <span key={from} className={classes}>{source.slice(from, to)}</span>)
    cursor = to
  })
  return [...parts, source.slice(cursor)]
}

export function PropertyYaml({ name, value, measure }: { measure: () => void; name: string; value: string }) {
  const [expanded, expand] = useState(false)
  useLayoutEffect(measure, [expanded, measure])
  return <>
    <FileCode aria-hidden="true" className="m-1.5 size-4 text-muted-foreground" />
    <span className="px-1.5 py-1 text-muted-foreground wrap-anywhere">{name}</span>
    <div className="cm-property-value cm-property-yaml">
      <Button type="button" variant="ghost" size="sm" aria-expanded={expanded} aria-label={'YAML for ' + name}
        className="gap-1.5 px-1.5 text-sm font-normal text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground" onClick={() => expand(!expanded)}>
        YAML <ChevronDown className="size-3.5" />
      </Button>
      {expanded && <div className="w-full min-w-0 px-1.5 pb-1">
        <pre>{highlight(value)}</pre>
        <p className="mt-1 text-xs text-muted-foreground">Edit in Markdown mode.</p>
      </div>}
    </div>
  </>
}
