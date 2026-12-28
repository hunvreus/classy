import { useEffect, useRef, useState } from 'react'
import { normalizedFilePath } from '@/lib/workspace/file-path'
import { fileSettings, validateFilePath } from './file-settings'
import type { WorkspaceOptions } from './use-workspace-config'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { SettingsRow } from '@/features/settings/settings-row'
import type {
  FileBase,
  LinkPath,
  LinkSyntax,
} from '@/lib/workspace/api'
import {
  fileCategoryLabels,
  type FileCategory,
} from '@/lib/workspace/file-types'

export function WorkspaceFileSettingsSection({ config, save, saveAsync }: WorkspaceOptions) {
  const { base, allowed, linkPath, linkSyntax, path } = fileSettings(config)
  const relativeBase = base === 'workspace-root' ? 'workspace root' : 'current note folder'
  return (
    <>
      <section className="scroll-mt-6 space-y-4" id="links">
        <h2 className="text-base font-semibold">Links</h2>

        <div className="divide-y gap-0 rounded-lg border bg-card">
          <SettingsRow
            label={
              <>
                <Label>Link format</Label>
                <p className="text-sm text-muted-foreground">Syntax used when inserting internal links and files.</p>
              </>
            }
          >
            <Select
              onValueChange={(value) => save({ links: { syntax: value as LinkSyntax } })}
              value={linkSyntax}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="wikilink">Wikilinks</SelectItem>
                  <SelectItem value="markdown">Markdown</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>

          <SettingsRow
            label={
              <>
                <Label>Link paths</Label>
                <p className="text-sm text-muted-foreground">Path style used when inserting internal links.</p>
              </>
            }
          >
            <Select
              onValueChange={(value) => save({ links: { path: value as LinkPath } })}
              value={linkPath}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="absolute">Path relative to workspace root</SelectItem>
                  <SelectItem value="relative">Path relative to current note</SelectItem>
                  <SelectItem value="shortest">Shortest path</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>
        </div>
      </section>

      <section className="scroll-mt-6 space-y-4" id="files">
        <h2 className="text-base font-semibold">Files</h2>

        <div className="divide-y gap-0 rounded-lg border bg-card">
          <SettingsRow
            label={
              <>
                <Label>File location</Label>
                <p className="text-sm text-muted-foreground">Where pasted, dropped, and selected files are stored.</p>
              </>
            }
          >
            <div>
              <Select
                onValueChange={(value) => save({ files: { base: value as FileBase } })}
                value={base}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="note-folder">Same folder as current note</SelectItem>
                    <SelectItem value="workspace-root">Root folder of the workspace</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </SettingsRow>

          <SettingsRow
            label={
              <>
                <Label htmlFor="file-path">Subfolder</Label>
                <p className="text-sm text-muted-foreground">
                  Optional folder inside the {relativeBase}. Missing folders are created on upload.
                </p>
              </>
            }
          >
            <UploadPath path={path ?? ''} save={saveAsync} />
          </SettingsRow>

          {fileCategoryOrder.map((category) => (
            <SettingsRow
              controlClassName="flex justify-end"
              key={category}
              label={
                <>
                  <Label htmlFor={`allow-${category}`}>{fileCategoryLabels[category]}</Label>
                  <p className="text-sm text-muted-foreground">
                    Allow {fileCategoryUploadLabels[category]} uploads.
                  </p>
                </>
              }
            >
              <Switch
                id={`allow-${category}`}
                checked={allowed[category]}
                onCheckedChange={value => save({ files: { allowed: { [category]: value } } })}
              />
            </SettingsRow>
          ))}
        </div>
      </section>
    </>
  )
}

function UploadPath({ path, save }: { path: string; save: WorkspaceOptions['saveAsync'] }) {
  const [draft, setDraft] = useState<{ text: string; failed?: boolean } | null>(null)
  const value = draft?.text ?? path
  const error = draft?.failed ? 'Couldn’t save. Press Enter to retry or Escape to discard.' : validateFilePath(value)
  const pending = useRef<(() => void) | null>(null)

  function flush() {
    const commit = pending.current
    pending.current = null
    commit?.()
  }

  useEffect(() => () => flush(), [])

  function change(text: string) {
    const next = { text }
    setDraft(next)
    pending.current = null
    if (validateFilePath(text)) return
    const normalized = normalizedFilePath(text)
    pending.current = async () => {
      try {
        if (normalized !== path) await save({ files: { path: normalized || null } })
        setDraft(current => current === next ? null : current)
      } catch {
        setDraft(current => current === next ? { text, failed: true } : current)
      }
    }
  }

  useEffect(() => {
    if (!draft || error) return
    const timer = window.setTimeout(flush, 1000)
    return () => window.clearTimeout(timer)
  }, [draft, error])

  return (
    <div className="space-y-2">
      <Input
        aria-invalid={!!error}
        aria-describedby={error ? 'file-path-error' : undefined}
        id="file-path"
        onChange={event => change(event.target.value)}
        onBlur={flush}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            pending.current = null
            setDraft(null)
          }
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            if (draft?.failed) change(draft.text)
            if (!error || draft?.failed) event.currentTarget.blur()
          }
        }}
        placeholder="e.g. files"
        value={value}
      />
      {error && <p id="file-path-error" className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

const fileCategoryOrder: Array<FileCategory> = ['images', 'documents', 'audio', 'video']
const fileCategoryUploadLabels: Record<FileCategory, string> = {
  audio: 'audio',
  documents: 'document',
  images: 'image',
  video: 'video',
}
