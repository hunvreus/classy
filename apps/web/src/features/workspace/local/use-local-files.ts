import type { EditorView } from '@codemirror/view'
import { Text } from '@codemirror/state'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { pendingMath } from '@/lib/editor/math'
import { finishPropertyEdit } from '@/lib/editor/properties'
import { hasPropertyInput } from '@/lib/editor/property-session'
import { moveLocalHints } from '@/lib/editor/property-hints'
import { useLocalSection } from './section'
import type { LocalMatch } from './search-files'
import { diskMessage, draftFilename, isMarkdown, openFile, type Disk, type Entry, type LocalDocument, type PickAction } from './files'

export type LocalFiles = ReturnType<typeof useLocalFiles>
export type FileCommand = PickAction | 'newNote' | 'save' | 'saveAs'
type Choice = 'save' | 'discard' | 'cancel'
type Prompt = { name: string; answer: (choice: Choice) => void }
export type CloseRequest = { id: string; answer: (allow: boolean) => Promise<void> }
export type Intent = { id: string; action: FileCommand | 'preferences' | 'close' }

export function useLocalFiles(disk: Disk, intent?: Intent, close?: CloseRequest) {
  const section = useLocalSection()
  const [roots, setRoots] = useState<Entry[]>()
  const [failure, setFailure] = useState<string>()
  const [active, setActive] = useState<LocalDocument | null>(null)
  const [copy, setCopy] = useState<Entry | null>(null)
  const [operation, setOperation] = useState<'refresh' | 'file' | null>(null)
  const [opening, setOpening] = useState<Entry>()
  const [slowRead, setSlowRead] = useState<Entry>()
  const [selection, setSelection] = useState<LocalMatch>()
  const [refreshed, setRefreshed] = useState(0)
  const [opened, setOpened] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [prompt, setPrompt] = useState<Prompt>()
  const unsaved = useRef(false)
  const running = useRef(false)
  const closing = useRef<string>(undefined)
  const editor = useRef<EditorView | null>(null)
  const text = useRef<Text | null>(null)
  const handled = useRef<string>(undefined)

  const list = useCallback(async () => {
    try {
      setRoots(await disk.list())
      setFailure(undefined)
    } catch (error) {
      setFailure(diskMessage(error))
    }
  }, [disk])
  useEffect(() => { void list() }, [list])
  useEffect(() => {
    if (!opening) return
    const timer = setTimeout(() => setSlowRead(opening), 200)
    return () => clearTimeout(timer)
  }, [opening])

  async function run(task: () => Promise<void>, operation: 'refresh' | 'file' = 'file') {
    if (running.current) return
    // Native commands can run without blurring the field. Finish its edit
    // before locking the editor and taking a snapshot for the operation.
    if (editor.current && hasPropertyInput(editor.current.state)) finishPropertyEdit(editor.current)
    running.current = true
    setOperation(operation)
    try { await task() }
    catch (error) { toast.error(diskMessage(error)) }
    finally {
      running.current = false
      setOperation(null)
      setOpening(undefined)
      setSlowRead(undefined)
    }
  }

  function changed(value: boolean) {
    if (unsaved.current === value) return
    unsaved.current = value
    setDirty(value)
    return disk.dirty(value).catch(() => toast.error('Couldn’t update the quit warning.'))
  }

  function hasPendingInput() {
    const state = editor.current?.state
    return !!state && (hasPropertyInput(state) || !!pendingMath(state))
  }

  async function write(action: 'save' | 'saveAs' | 'attach') {
    const snapshot = text.current
    if (!active || active.text === null || !snapshot) return false
    if (editor.current && pendingMath(editor.current.state)) {
      toast.error('Finish or discard the formula in Visual mode before saving.')
      return false
    }
    if (action !== 'attach' && hasPendingInput()) {
      toast.error('Finish or discard the property before saving.')
      return false
    }
    const saved = active.entry
      ? await disk.save(action === 'saveAs' ? 'saveAs' : 'save', active.entry.id, active.version, snapshot.toString())
      : await disk.saveNew(snapshot.toString(), active.parent?.id)
    if (!saved) return false
    const { entry, version, createdAt, updatedAt } = saved
    setActive({ entry, version, createdAt, updatedAt, text: snapshot, markdown: isMarkdown(entry.name) })
    // Attaching to an untitled note requires creating the file first.
    // Its pending path still needs saving after the picker returns.
    await changed(text.current !== snapshot || hasPendingInput())
    if (entry.id !== active.entry?.id) {
      setSelection({ entry, parents: saved.parents ?? [] })
      await list()
    }
    return (action === 'attach' ? text.current === snapshot : !unsaved.current) && entry
  }

  // Keep the original document and warning intact until a replacement has loaded.
  async function canLeave() {
    if (!unsaved.current) return true
    const name = active?.entry?.name ?? draftFilename(text.current?.toString() ?? '')
    const choice = await new Promise<Choice>(answer => setPrompt({ name, answer }))
    setPrompt(undefined)
    if (choice === 'save') return !!(await write('save'))
    return choice === 'discard'
  }

  async function leave(navigate: () => Promise<void>) {
    await run(async () => {
      if (!(await canLeave())) return
      if (unsaved.current) await disk.dirty(false)
      try { await navigate() }
      catch (error) {
        if (unsaved.current) await disk.dirty(true)
        throw error
      }
    })
  }

  function show(file: LocalDocument | null, match?: LocalMatch) {
    text.current = file?.text ?? null
    void changed(false)
    setSelection(match)
    setActive(file)
    setOpened(value => value + 1)
  }

  function newNote(parent?: Entry) {
    return run(async () => {
      if (await canLeave()) show({ parent, text: Text.empty, markdown: true })
    })
  }

  async function reload(entry: Entry, match?: LocalMatch) {
    if (unsaved.current) return
    const file = await openFile(disk, entry)
    if (file && !unsaved.current && active?.entry && file.version !== active.version) show(file, match)
  }

  async function load(match: LocalMatch) {
    const item = match.entry
    if (item.folder || item.id === active?.entry?.id) {
      setSelection(match)
      if (!item.folder) await reload(item, match)
      return
    }
    if (!(await canLeave())) return
    const snapshot = text.current
    setOpening(item)
    const file = await openFile(disk, item)
    if (snapshot !== text.current) {
      toast.warning('The current file changed while opening another file. Save your edits and try again.')
      return
    }
    if (file) show(file, match)
  }

  function pick(action: PickAction) {
    void run(async () => {
      const { entries: selected, skipped } = await disk.pick(action)
      if (skipped.length) toast.warning(`Couldn’t open ${skipped.join(', ')}. Check that the files are still available.`)
      if (!selected.length) return
      await list()
      const entry = selected.find(entry => !entry.folder) ?? selected[0]
      await load({ entry, parents: [] })
    })
  }

  function save(action: 'save' | 'saveAs') {
    if (!active || active.text === null || (active.entry && action === 'save' && !unsaved.current)) return
    return run(async () => { await write(action) })
  }

  function attach(source: 'all' | 'image' | 'drop' | File, insert: (paths: string[]) => void) {
    return run(async () => {
      if (!active?.markdown) return
      // Claim the native drop before the Save dialog can outlast its expiry.
      const token = source === 'drop' ? await disk.stageDrop() : undefined
      const entry = active.entry ?? await write('attach')
      if (!entry || !isMarkdown(entry.name)) return
      const paths = typeof source === 'string'
        ? await disk.attach(entry.id, source === 'image' ? 'image' : 'all', token)
        : [await disk.paste(entry.id, source)]
      if (!paths?.length) return
      insert(paths)
      if (typeof source !== 'string') setRefreshed(value => value + 1)
    })
  }

  function command(action: FileCommand) {
    if (action === 'newNote') void newNote()
    else if (action === 'save' || action === 'saveAs') void save(action)
    else pick(action)
  }

  useEffect(() => {
    if (!close || closing.current === close.id) return
    closing.current = close.id
    if (running.current) {
      void close.answer(false)
      return
    }
    void run(async () => {
      let allow = false
      try { allow = await canLeave() }
      finally { await close.answer(allow) }
    })
  }, [close])

  useEffect(() => {
    if (!intent || handled.current === intent.id || running.current || copy) return
    handled.current = intent.id
    if (intent.action === 'close') show(null)
    else if (intent.action !== 'preferences') command(intent.action)
  })

  return {
    disk, editor, section, roots, failure, active, opened, refreshed, opening, slowRead, dirty, copy, selection,
    busy: operation !== null, refreshing: operation === 'refresh',
    setCopy, pick, save, attach, command, leave, newNote, prompt,
    async createFolder(parent: Entry, parents: Entry[], name: string) {
      const entry = await disk.createFolder(parent.id, name.trim())
      setSelection({ entry, parents: [...parents, parent] })
    },
    refresh: () => run(async () => {
      await list()
      setRefreshed(value => value + 1)
      if (active?.entry) await reload(active.entry, selection)
    }, 'refresh'),
    edit(value: Text, pendingInput = false) {
      text.current = value
      void changed(pendingInput || !active?.text || !value.eq(active.text))
    },
    select(entry: Entry, parents: Entry[]) {
      return run(() => load({ entry, parents }))
    },
    relocate: (item: Entry) => run(async () => {
      const from = isMarkdown(item.name) ? await disk.path(item.id).catch(() => undefined) : undefined
      const moved = await disk.relocate(item.id)
      if (!moved) return
      if (from) moveLocalHints(from, await disk.path(moved.entry.id).catch(() => undefined))
      if (active && "version" in active && active.entry.id === item.id) {
        setActive({ ...active, entry: moved.entry })
        setSelection(moved)
      }
      await list()
      setRefreshed(value => value + 1)
    }),
    reveal: (item: Entry) => run(async () => { await disk.reveal(item.id) }),
    remove: (item: Entry) => run(async () => {
      const current = active?.entry?.root === item.id
      if (current && !(await canLeave())) return
      if (!(await disk.remove(item.id))) return
      if (selection?.entry.root === item.id) setSelection(undefined)
      if (current) show(null)
      else if (active && !active.entry && active.parent?.root === item.id) setActive({ ...active, parent: undefined })
      await list()
    }),
  }
}
