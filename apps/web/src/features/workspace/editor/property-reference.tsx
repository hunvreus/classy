import { HoverCard } from 'radix-ui'
import { fetchLinkPreview } from '@/lib/editor/preview-api'
import { createPreviewCard, filePreviewSpec, type PreviewSpec } from '@/lib/editor/preview-tooltip'
import { toast } from 'sonner'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { FilePickerContent } from './file-picker'
import type { PropertyControl } from './use-property-edit'
import type { PropertyFiles } from '@/lib/editor/property-files'
import type { EmbedTarget } from '@/lib/editor/link-format'
import { openFilePreview } from '@/lib/files/viewer'
import { referenceType, validReference } from '@/lib/editor/property-values'

type CardProps =
  | { file?: EmbedTarget; url: string; error?: never; kind?: never }
  | { error: string; kind: 'image' | 'link' | 'file'; file?: never; url?: never }

// Only saved, valid references can request a preview.
function PropertyCard({ file, url, error, kind }: CardProps) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let disposed = false
    let src: string | undefined
    let spec: PreviewSpec
    if (error !== undefined) {
      spec = { type: kind, fallback: error, load: Promise.resolve(null) }
    } else if (file?.local && file.contentType?.startsWith('image/')) {
      const load = file.local.load().then(blob => {
        if (disposed) return null
        src = URL.createObjectURL(blob)
        return { alt: file.label, meta: file.label, url: src }
      })
      spec = { type: 'image', fallback: 'Image not found', load }
    } else if (file) {
      spec = filePreviewSpec({ ...file, url })
    } else {
      spec = { type: 'link', fallback: 'Preview unavailable', load: fetchLinkPreview(url) }
    }
    const card = createPreviewCard(spec)
    if (file?.local) {
      const local = file.local
      card.dom.addEventListener('click', event => {
        event.preventDefault()
        local.open()
      })
    }
    host.current!.append(card.dom)
    card.positioned()
    return () => {
      disposed = true
      if (src) URL.revokeObjectURL(src)
      card.destroy()
      card.dom.remove()
    }
  }, [file, url, error, kind])
  return <div ref={host} />
}

function ReferencePreview({ file, value, open, invalid, external, imageField, preview }: {
  imageField: boolean
  preview: boolean
  invalid: boolean
  external: boolean
  file?: EmbedTarget
  value: string
  open: boolean
}) {
  const [available, setAvailable] = useState<boolean | undefined>(file?.local?.available ? undefined : true)
  useEffect(() => {
    if (!file?.local?.available) return
    let cancelled = false
    void file.local.available().catch(() => false).then(ok => {
      if (!cancelled) setAvailable(ok)
    })
    return () => { cancelled = true }
  }, [file?.path, file?.id])
  const missing = value && !open && !external && (!file || available === false)
  const error = invalid ? (external ? 'Enter an http:// or https:// URL.' : 'Check the file path.') :
    missing ? (imageField ? 'Image not found' : 'File not found') : undefined
  const url = external ? value : file?.local ? '#' : file?.url
  const kind = external ? 'link' : imageField ? 'image' : 'file'
  const card = error ? <PropertyCard kind={kind} error={error} /> :
    preview && available && url ? <PropertyCard file={file} url={url} /> : null
  return <>
    {error && <div role="status" className="sr-only">{error}</div>}
    {!open && card && <HoverCard.Portal>
      <HoverCard.Content className="z-50" side="top" sideOffset={8} collisionPadding={8}>
        {card}
      </HoverCard.Content>
    </HoverCard.Portal>}
  </>
}

type ReferenceProps = Pick<PropertyControl, 'onInput' | 'onChange' | 'onCancel' | 'onDismiss' | 'begin' | 'skipBlur' | 'disabled'> & {
  files?: PropertyFiles
  initialInput?: string
  label: string
  type: 'file' | 'image' | 'url'
  value: string
  revision: number
}

export function PropertyReference({ files, type, value, initialInput, onInput, revision, label, disabled,
  begin, onChange, onCancel, skipBlur, onDismiss }: ReferenceProps) {
  const [open, setOpen] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const hovered = useRef(false)
  const [busy, setBusy] = useState(false)
  const [typed, setTyped] = useState(initialInput ?? value)
  const external = type === 'url' || referenceType(typed) === 'url'
  const invalid = !!typed && !validReference(type, typed)
  const input = useRef<HTMLTextAreaElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const pickerId = useId()
  const picking = useRef(false)
  // The native dialog temporarily locks the note. Only the original mounted
  // row may apply its result, even if a replacement row has the same name.
  const mounted = useRef(false)
  const pending = useRef<{ path?: string } | undefined>(undefined)
  const [ready, setReady] = useState(false)
  function display(path: string) {
    if (input.current) input.current.value = path
    setTyped(path)
  }
  function commit(path?: string) {
    // A later blur must resubmit the chosen path, never the search filter.
    if (path) display(path)
    const draft = input.current?.value ?? value
    if (!path && draft && !validReference(type, draft)) {
      display(value)
      onDismiss()
      return false
    }
    return onChange(path ?? draft)
  }
  function conflict() {
    toast.error('The property changed. Choose the file again.')
  }
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (pending.current?.path) conflict()
    }
  }, [])
  useLayoutEffect(() => {
    if (disabled || !ready || !pending.current) return
    const { path } = pending.current
    picking.current = false
    pending.current = undefined
    setReady(false)
    if (!commit(path) && path) conflict()
  }, [disabled, ready, onChange])
  async function pick() {
    if (!files?.pick || !begin()) return
    picking.current = true
    let path
    try {
      path = await files.pick(type === 'image')
    } catch {
      toast.error('Could not choose the file.')
    }
    if (!mounted.current) {
      if (path) conflict()
      return
    }
    pending.current = { path }
    setReady(true)
  }
  // The input and its portaled picker share one blur boundary. Radix can
  // report outside focus after blur, or miss it before the picker mounts.
  function leave(target: EventTarget | null) {
    hovered.current = false
    if (picking.current || busy || target === input.current) return
    if (target instanceof Element && target.closest('[data-property-picker]')?.id === pickerId) return
    setOpen(false)
    if (!skipBlur(target)) commit()
  }
  function cancel() {
    display(value)
    if (open) input.current?.focus({ preventScroll: true })
    setOpen(false)
    onCancel()
  }
  const file = !external && value && typed === value ? files?.resolve(value) : undefined
  const image = type === 'image'
  const upload = files?.upload
  function show() {
    if (type === 'url') return
    if (files?.pick && !picking.current) void pick()
    else if (!open && files?.list && begin()) {
      setPreviewOpen(false)
      setOpen(true)
    }
  }
  // A click can schedule a preview on both pointer entry and focus. Ignore
  // delayed opens after keyboard navigation leaves the pointer behind.
  function preview(next: boolean) {
    setPreviewOpen(next && !open && (hovered.current || input.current === document.activeElement))
  }
  function select(path: string) {
    if (!mounted.current) return conflict()
    setOpen(false)
    if (!commit(path)) conflict()
  }
  return <Popover open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
    <HoverCard.Root open={previewOpen} onOpenChange={preview} openDelay={300} closeDelay={120}>
      <HoverCard.Trigger asChild><PopoverAnchor asChild>
        <textarea ref={input} rows={1} aria-label={label} defaultValue={initialInput ?? value} disabled={disabled}
          placeholder={type === 'url' ? 'https://…' : 'File path'} aria-invalid={invalid}
          aria-controls={open ? pickerId : undefined} aria-haspopup={type === 'url' ? undefined : 'dialog'} aria-expanded={type === 'url' ? undefined : open}
          onPointerMove={() => { hovered.current = true }}
          onPointerLeave={() => { hovered.current = false }}
          onFocus={() => { if (!files?.pick) show() }}
          onClick={show}
          onInput={event => {
            onInput(event.currentTarget.value)
            setTyped(event.currentTarget.value)
            if (!files?.pick) show()
          }}
          onBlur={event => leave(event.relatedTarget)}
          onKeyDownCapture={event => {
            if (event.defaultPrevented || event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              if (!value || typed !== value || invalid) return
              if (external) window.open(value, '_blank', 'noopener,noreferrer')
              else if (file?.local) file.local.open()
              else if (file) openFilePreview(file.id)
              return
            }
            if (event.key === 'ArrowDown' && (event.altKey || (open && results.current))) {
              event.preventDefault()
              show()
              if (results.current) results.current.focus({ preventScroll: true })
              else requestAnimationFrame(() => results.current?.focus({ preventScroll: true }))
            } else if (event.key === 'Escape') {
              event.preventDefault()
              cancel()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }} />
      </PopoverAnchor></HoverCard.Trigger>
      <ReferencePreview key={JSON.stringify([file?.id, file?.path, file?.url, revision])}
        imageField={image} preview={typed === value && files?.previews?.[external ? 'links' : 'files'] !== false}
        file={file} value={typed === value ? value : ''} open={open} external={external} invalid={invalid} />
    </HoverCard.Root>
    {open && <FilePickerContent id={pickerId} pathField={input} results={results} query={typed === value ? '' : typed} imagesOnly={image} targets={files?.list?.() ?? []}
      onLeave={leave} onEscape={cancel}
      select={item => select(item.path)} busy={busy} setBusy={setBusy}
      categories={upload?.categories} upload={upload && (async ([file]) => {
        try {
          const path = await upload.save(file, image)
          if (path) select(path)
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Could not upload the file.')
        }
      })} />}
  </Popover>
}
