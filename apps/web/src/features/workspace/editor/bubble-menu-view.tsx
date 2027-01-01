import { LinkInput, type LinkOptions } from './link-input'
import { shortcutLabel, type Shortcut } from '@/lib/editor/shortcuts'
import { closeHoverTooltips, repositionTooltips, type EditorView } from '@codemirror/view'
import {
  InlineMath,
  Bold as BoldIcon,
  Ellipsis as EllipsisIcon,
  Check as CheckIcon,
  Code as CodeIcon,
  Italic as ItalicIcon,
  Link as LinkIcon,
  MessageSquareText as MessageSquareTextIcon,
  RemoveFormatting as RemoveFormattingIcon,
  Unlink as UnlinkIcon,
} from '@/components/icons'
import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { type selectedImage, copyFileLink } from '@/lib/editor/file-embed'
import { imageAlt, withImageAlt } from '@/lib/editor/image-markdown'
import { FieldError } from '@/components/ui/field'
import { applyInline, type TargetRange } from '@/lib/editor/inline-actions'
import { isHeadingTarget } from '@/lib/editor/heading-search'
import { openFilePreview } from '@/lib/files/viewer'
import { Toggle } from '@/components/ui/toggle'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import {
  toggleInlineMath,
  clearMarkdownInline,
  formatMarkdownBlock,
  formatMarkdownLink,
  readMarkdownSelectionState,
  toggleMarkdownInline,
  unlinkMarkdown,
} from '@/lib/editor/markdown-commands'
import type { MarkdownBlockFormat } from '@/lib/editor/markdown-format'
import { cn } from '@/lib/utils'

type EditorBubbleMenuViewProps = {
  links?: LinkOptions
  target: number
  range: TargetRange
  linkRequest?: number
  commentEnabled: boolean
  image: ReturnType<typeof selectedImage>
  formattingEnabled: boolean
  onComment?: (view: EditorView) => boolean
  version: number
  view: EditorView
}

const BLOCK_OPTIONS: Array<{ label: string; value: MarkdownBlockFormat }> = [
  { label: 'Text', value: 'text' },
  { label: 'Heading 1', value: 'heading-1' },
  { label: 'Heading 2', value: 'heading-2' },
  { label: 'Heading 3', value: 'heading-3' },
  { label: 'Bulleted list', value: 'bulleted-list' },
  { label: 'Numbered list', value: 'numbered-list' },
  { label: 'Task list', value: 'task-list' },
  { label: 'Quote', value: 'quote' },
  { label: 'Callout', value: 'callout' },
  { label: 'Math block', value: 'math' },
  { label: 'Code block', value: 'code-block' },
]

export function EditorBubbleMenuView({
  target,
  range,
  links,
  linkRequest,
  commentEnabled,
  formattingEnabled,
  image,
  onComment,
  version,
  view,
}: EditorBubbleMenuViewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const state = useMemo(() => readMarkdownSelectionState(view, range), [view, version, range])
  const file = image?.file
  const isImage = Boolean(image)
  const existingUrl = state.linkUrl
  const doc = view.state.doc
  const source = image ? doc.sliceString(image.from, image.to) : ''
  const initialPanel = existingUrl && !isImage ? 'link' : null
  const [panel, setPanel] = useState<'link' | 'alt' | null>(initialPanel)
  const [draft, setDraft] = useState(existingUrl)
  const alt = panel === 'alt'
  const invalid = alt && source.startsWith('![[') && /[\[\]|]/.test(draft)

  useLayoutEffect(() => {
    repositionTooltips(view)
  }, [view, panel, isImage, invalid])

  useLayoutEffect(() => {
    if (!formattingEnabled || !panel) return
    view.dom.dataset.linkEditor = 'true'
    view.dispatch({ effects: closeHoverTooltips })
    return () => {
      delete view.dom.dataset.linkEditor
    }
  }, [view, formattingEnabled, panel])

  // A selection can grow by mouse drag or Shift+Arrow. Don't steal focus from the editor.
  useEffect(() => {
    setDraft(existingUrl)
    setPanel(initialPanel)
  }, [target, existingUrl, initialPanel, source])

  const [focusRequest, setFocusRequest] = useState(0)
  const openPanel = (next: 'link' | 'alt') => {
    setDraft(next === 'alt' ? imageAlt(source) : existingUrl)
    setPanel(next)
    setFocusRequest(value => value + 1)
  }

  useLayoutEffect(() => {
    if (!focusRequest) return
    // Wait for React to mount the input and CodeMirror to position the tooltip.
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus({ preventScroll: true })
      // Keep the editable fragment in view, even for deeply nested notes.
      const anchored = panel === 'link' && input.value.includes('#')
      input.setSelectionRange(0, input.value.length, anchored ? 'forward' : 'backward')
      input.scrollLeft = anchored ? input.scrollWidth : 0
    })
    return () => cancelAnimationFrame(frame)
  }, [focusRequest])

  useEffect(() => {
    if (linkRequest && formattingEnabled) openPanel('link')
  }, [linkRequest, formattingEnabled])

  const cancel = () => {
    setPanel(null)
    view.focus()
  }

  function submitLink(url: string, wiki = links?.format.syntax === 'wikilink' && isHeadingTarget(url)) {
    if (!url.trimStart().startsWith('##') && formatMarkdownLink(view, url, wiki)) setPanel(null)
  }

  function submitAlt() {
    if (!image || invalid) return
    if (applyInline({ view, doc, from: image.from, to: image.to }, withImageAlt(source, draft), range)) cancel()
  }

  return (
    <div ref={menuRef} className={cn(
      'relative inline-flex max-w-[calc(100vw-16px)] animate-in flex-col items-stretch gap-1 fade-in-0 duration-100',
      !image && 'zoom-in-95 slide-in-from-bottom-1',
    )}>
      <div className={cn(
        'flex items-center gap-0.5 overflow-x-auto scrollbar scrollbar-thin whitespace-nowrap rounded-md border border-border bg-popover p-0.5 text-popover-foreground shadow-sm',
        image && 'max-w-full self-end',
      )}>
        {formattingEnabled ? (
          <>
            {!image && (
              <>
                <NativeSelect
                  aria-label="Block format"
                  className="w-36"
                  iconClassName="right-1.5 size-3.5 opacity-50"
                  onChange={(event) => formatMarkdownBlock(view, event.target.value as MarkdownBlockFormat)}
                  onClick={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                  selectClassName="rounded-[min(var(--radius-md),12px)] border-transparent bg-transparent bg-clip-padding py-0.5 pr-6 pl-2 text-[0.8rem] shadow-none hover:bg-foreground/5 focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent"
                  size="sm"
                  value={state.blockFormat}
                >
                  {BLOCK_OPTIONS.map((option) => (
                    <NativeSelectOption key={option.value} value={option.value}>
                      {option.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {inlineTools.map(({ format, label, Icon }) => (
                  <Toggle
                    key={format}
                    aria-label={label}
                    title={`${label} (${shortcutLabel(format)})`}
                    className="size-7 min-w-7 rounded-md p-0 hover:bg-foreground/5 aria-pressed:bg-accent data-[state=on]:bg-accent aria-pressed:hover:bg-accent"
                    pressed={state[format]}
                    onMouseDown={(event) => event.preventDefault()}
                    onPressedChange={() => toggleMarkdownInline(view, format)}
                  >
                    <Icon />
                  </Toggle>
                ))}
                <ToolbarButton label="Inline math" disabled={!state.canFormatMath} onClick={() => toggleInlineMath(view)}>
                  <InlineMath />
                </ToolbarButton>
                <ToolbarButton label="Clear inline formatting" onClick={() => clearMarkdownInline(view)}>
                  <RemoveFormattingIcon />
                </ToolbarButton>
              </>
            )}
            <ToolbarButton
              active={Boolean(existingUrl)}
              expanded={panel === 'link'}
              label="Link"
              shortcut="link"
              onClick={() => openPanel('link')}
            >
              <LinkIcon />
            </ToolbarButton>
            {image && (
              <ToolbarButton expanded={alt} label="Edit alt text" onClick={() => openPanel('alt')}>
                <span className="grid size-4 shrink-0 place-content-center text-[10px] leading-none font-semibold [text-box:trim-both_cap_alphabetic]">ALT</span>
              </ToolbarButton>
            )}
            {(image || commentEnabled) && <div className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />}
          </>
        ) : null}
        {commentEnabled ? (
          <ToolbarButton
            label="Comment"
            onClick={() => {
              onComment?.(view)
            }}
            shortcut="comment"
            text="Comment"
          >
            <MessageSquareTextIcon data-icon="inline-start" />
          </ToolbarButton>
        ) : null}
        {file && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button aria-label="Image options" size="icon-sm" variant="ghost">
                <EllipsisIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={(event) => event.preventDefault()}>
              <DropdownMenuItem onSelect={() => file.local ? file.local.open() : openFilePreview(file.id)}>Open image</DropdownMenuItem>
              {!file.local && <DropdownMenuItem asChild>
                <a href={file.url} download={file.label}>Download</a>
              </DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => copyFileLink(file)}>Copy file link</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {formattingEnabled && panel ? (
        <div className={cn(
          // Keep Firefox from resetting the destination's horizontal scroll when the transform ends.
          'flex animate-in items-center gap-0.5 overflow-hidden whitespace-nowrap rounded-md border border-border bg-popover p-0.5 text-popover-foreground shadow-sm fade-in-0 zoom-in-95 slide-in-from-top-1 duration-100 fill-mode-forwards',
          image ? 'absolute right-0 w-full flex-wrap [inset-block:var(--image-input-position)]' : 'w-0 min-w-full',
        )}>
          {alt ? (
            <Input
              aria-label="Alt text"
              aria-invalid={invalid}
              ref={inputRef}
              className="h-7 min-w-0 flex-1 bg-background text-popover-foreground shadow-xs"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submitAlt()
                else if (event.key === 'Escape') cancel()
                else return
                event.preventDefault()
              }}
              placeholder="Describe the image"
              value={draft}
            />
          ) : (
            <LinkInput
              inputRef={inputRef}
              anchor={menuRef}
              options={links}
              view={view}
              range={range}
              draft={draft}
              setDraft={setDraft}
              cancel={cancel}
              submit={submitLink}
            >
              {(confirm, disabled) => (
                <ToolbarButton disabled={disabled} label="Set link" onClick={confirm}>
                  <CheckIcon />
                </ToolbarButton>
              )}
            </LinkInput>
          )}
          {alt && (
            <ToolbarButton disabled={invalid} label="Set alt text" onClick={submitAlt}>
              <CheckIcon />
            </ToolbarButton>
          )}
          {!alt && existingUrl && (
            <ToolbarButton
              label="Unlink"
              onClick={() => {
                unlinkMarkdown(view)
                setPanel(null)
              }}
            >
              <UnlinkIcon />
            </ToolbarButton>
          )}
          {invalid && (
            <FieldError className="w-full whitespace-normal p-1">
              Wikilink alt text cannot contain brackets or pipes.
            </FieldError>
          )}
        </div>
      ) : null}
    </div>
  )
}

const inlineTools = [
  { format: 'bold', label: 'Bold', Icon: BoldIcon },
  { format: 'italic', label: 'Italic', Icon: ItalicIcon },
  { format: 'code', label: 'Code', Icon: CodeIcon },
] as const

function ToolbarButton({
  active = false,
  expanded,
  children,
  disabled = false,
  label,
  onClick,
  shortcut,
  text,
}: {
  active?: boolean
  expanded?: boolean
  children: React.ReactNode
  disabled?: boolean
  label: string
  onClick: () => void
  shortcut?: Shortcut
  text?: string
}) {
  const title = shortcut ? `${label} (${shortcutLabel(shortcut)})` : label

  return (
    <Button
      aria-label={label}
      aria-expanded={expanded}
      className={cn(
        text && 'gap-1.5 px-2',
        'hover:bg-foreground/5 dark:hover:bg-foreground/5',
        (active || expanded) && 'bg-accent hover:bg-accent aria-expanded:bg-accent dark:hover:bg-accent',
      )}
      disabled={disabled}
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      size={text ? 'sm' : 'icon-sm'}
      title={title}
      type="button"
      variant="ghost"
    >
      {children}
      {text ? <span>{text}</span> : null}
    </Button>
  )
}
