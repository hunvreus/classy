import { ViewPlugin, type EditorView } from '@codemirror/view'
import { useId, useMemo, useRef, useState } from 'react'
import { ArrowUpRight } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { mathSourceLimit } from '@/lib/editor/code-features'
import { canEdit } from '@/lib/editor/helpers'
import { closeMath, editMath, mathDraft, saveMath, type MathDraft, type MathError } from '@/lib/editor/math'
import { editorRangeAnchor } from '@/lib/editor/range-rect'
import { cn } from '@/lib/utils'
import { destroyWidget, renderWidget } from './widget-root'

export const mathEditor = ViewPlugin.define(view => {
  let host: HTMLElement | undefined
  function destroy() {
    if (host) destroyWidget(host)
    host = undefined
  }
  function render() {
    const draft = view.state.field(mathDraft)
    if (!draft) return destroy()
    host ??= document.createElement('div')
    renderWidget(host, <MathEditor view={view} draft={draft} editable={canEdit(view.state)} />)
  }
  render()
  return {
    destroy,
    update({ state, startState }) {
      if (state.field(mathDraft) !== startState.field(mathDraft, false) || canEdit(state) !== canEdit(startState)) render()
    },
  }
})

function MathEditor({ view, draft, editable }: { view: EditorView; draft: MathDraft; editable: boolean }) {
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const [error, setError] = useState<MathError>()
  const errorId = useId()
  const { block, from, value, stale } = draft
  const Field = block ? Textarea : Input
  const anchor = useMemo(() => {
    const formula = view.contentDOM.querySelector<HTMLElement>('.cm-math-preview')
    // When a peer removes the formula, leave the draft available to copy.
    return formula ? { current: formula } : editorRangeAnchor(view, { from, to: from })
  }, [view, from, stale, editable])
  const warning = stale ? 'This formula changed. Copy your edit before closing.'
    : !editable ? 'This note is read-only. Copy your edit before closing.'
    : undefined
  const tooLong = value.length >= mathSourceLimit
  const message = warning ?? (tooLong ? 'Shorten the formula to continue.' : error?.message)
  const disabled = !!warning || tooLong || !value.trim()

  function cancel() {
    closeMath(view)
    view.focus()
  }
  async function confirm(trigger: 'submit' | 'outside') {
    const failure = await saveMath(view, { focusEditor: trigger === 'submit' })
    if (failure) {
      setError(failure)
      input.current?.focus({ preventScroll: true })
    }
  }

  function dismiss() {
    if (!view.dom.isConnected || view.state.field(mathDraft, false) !== draft) return
    if (value === draft.original) closeMath(view)
    else void confirm('outside')
  }

  return (
    <Popover open onOpenChange={next => { if (!next) closeMath(view) }}>
      <PopoverAnchor virtualRef={anchor} />
      {/* A peer edit can resize the formula and replace its anchor in the same frame.
          Let Radix track the moving anchor without observing both sides of that resize. */}
      <PopoverContent
        className="cm-math-editor max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] gap-2 overflow-y-auto overscroll-contain p-2 scrollbar scrollbar-thin data-open:animate-none"
        aria-label={block ? 'Math block' : 'Inline math'}
        side={block ? 'bottom' : 'top'}
        sideOffset={8}
        updatePositionStrategy="always"
        hideWhenDetached
        collisionBoundary={view.scrollDOM}
        collisionPadding={8}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus({ preventScroll: true }) }}
        onCloseAutoFocus={event => event.preventDefault()}
        onEscapeKeyDown={event => {
          event.preventDefault()
          if (!event.isComposing) cancel()
        }}
        onInteractOutside={event => {
          if (event.target instanceof Element && event.target.closest('.cm-math-preview')) {
            event.preventDefault()
            return
          }
          const { originalEvent } = event.detail
          if (!('pointerType' in originalEvent)) {
            // Changing focus alone must not submit an edit.
            if (value !== draft.original) event.preventDefault()
            return
          }
          event.preventDefault()
          // Touch places the native caret before CodeMirror receives selectionchange.
          // Closing the preview earlier would restore the old caret.
          if (originalEvent.pointerType === 'touch' && view.hasFocus) requestAnimationFrame(dismiss)
          else dismiss()
        }}
      >
        <Field
          ref={(node: typeof input.current) => { input.current = node }}
          aria-label="LaTeX" aria-invalid={!warning && (tooLong || !!error?.invalid)}
          aria-describedby={message ? errorId : undefined}
          className={cn('font-mono', block && 'min-h-10 max-h-40 resize-none overflow-y-auto overscroll-contain scrollbar scrollbar-thin')}
          readOnly={!editable} defaultValue={value}
          rows={block ? 2 : undefined}
          autoCapitalize="off" autoCorrect="off" spellCheck={false}
          placeholder={block ? 'E = mc^2' : 'x^2'}
          onPaste={event => {
            // A single-line input would silently join separate commands.
            if (block || !/[\r\n]/.test(event.clipboardData.getData('text/plain').trim())) return
            event.preventDefault()
            setError({ invalid: false, message: 'Use a math block for multiple lines.' })
          }}
          onChange={event => {
            setError(undefined)
            view.dispatch({ effects: editMath.of(event.currentTarget.value) })
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.key !== 'Enter' || (event.shiftKey && block)) return
            event.preventDefault()
            void confirm('submit')
          }}
        />
        <FieldError id={errorId} role="status" className="text-xs wrap-anywhere">{message}</FieldError>
        <div className="flex items-center gap-1">
          <Button asChild size="sm" variant="ghost" className="mr-auto text-muted-foreground pointer-coarse:h-9">
            <a href="https://katex.org/docs/supported.html" target="_blank" rel="noopener noreferrer">
              LaTeX syntax
              <ArrowUpRight data-icon="inline-end" className="opacity-50" />
            </a>
          </Button>
          <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-9" onClick={cancel}>Cancel</Button>
          <Button type="button" size="sm" className="pointer-coarse:h-9" disabled={disabled} onClick={() => void confirm('submit')}>Done</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
