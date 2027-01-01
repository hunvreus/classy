import { decodeLinkPath, encodeMarkdownHref, encodeWikilinkTarget, splitWikilink } from '@classy/contracts/link-target'
import { headingFragment } from './headings'
import type { HeadingChoice } from './heading-search'
import type { LinkPath, LinkSyntax } from '@classy/contracts/workspace-config'
import { indexWorkspaceLinks, resolveWorkspaceLink, workspaceLinkPath } from '@classy/contracts/workspace-links'
import { fileTypeForExtension } from '@/lib/workspace/file-types'

export type LinkFormatOptions = {
  currentFolderPath?: string
  path: LinkPath
  syntax: LinkSyntax
}

type LinkTarget = {
  contentType?: string | null
  kind?: 'file' | 'note'
  label: string
  path: string
}

export type EmbedTarget = LinkTarget & {
  id: string
  url: string
  updatedAt?: string | null
  local?: { revision: number; available?: () => Promise<boolean>; load: () => Promise<Blob>; open: () => void }
}
export type WikilinkTarget = EmbedTarget & { description: string }

export function sameEmbed(a?: EmbedTarget, b?: EmbedTarget) {
  return a?.id === b?.id && a?.url === b?.url && a?.contentType === b?.contentType &&
    a?.local?.revision === b?.local?.revision && (a?.kind === 'note' || a?.updatedAt === b?.updatedAt)
}

export function formatInternalLink(
  target: LinkTarget,
  targets: Array<LinkTarget>,
  options: LinkFormatOptions,
) {
  const path = pathForTarget(target, targets, options)
  const embed = target.kind === 'file' && insertType(target) === 'embed'
  return formatLink({ embed, label: target.label, path, syntax: options.syntax })
}

export function formatUploadedFileLink(
  fileName: string,
  href: string,
  path: string,
  mimeType: string,
  options: LinkFormatOptions,
) {
  const extension = fileName.split('.').at(-1)?.toLowerCase()
  const fileType = extension ? fileTypeForExtension(extension, mimeType) : null
  const targetPath = options.path === 'relative' ? href : path
  return formatLink({
    embed: fileType?.insert === 'embed',
    label: fileName,
    path: targetPath,
    syntax: options.syntax,
  })
}

export function linkDestination(target: LinkTarget, targets: LinkTarget[], options: LinkFormatOptions) {
  const path = pathForTarget(target, targets, options)
  return options.syntax === 'wikilink' ? encodeWikilinkTarget(path) : encodeMarkdownHref(path)
}

// A heading query is still being edited. Encode spaces only when committing a Markdown link.
export function headingQuery(target: LinkTarget, targets: LinkTarget[], options: LinkFormatOptions) {
  return encodeWikilinkTarget(pathForTarget(target, targets, options)) + '#'
}

export function headingDestination({ target, heading }: HeadingChoice, targets: LinkTarget[], options: LinkFormatOptions) {
  const path = target ? linkDestination(target, targets, options) : ''
  return path + '#' + headingFragment(heading, options.syntax === 'wikilink')
}

export function formatHeadingLink(choice: HeadingChoice, targets: LinkTarget[], options: LinkFormatOptions) {
  const href = headingDestination(choice, targets, options)
  return options.syntax === 'wikilink' ? `[[${href}]]` : `[${escapeMarkdownLabel(choice.label)}](${href})`
}

function pathForTarget(
  target: LinkTarget,
  targets: Array<LinkTarget>,
  options: LinkFormatOptions,
) {
  return workspaceLinkPath(linkIndex(targets), options.currentFolderPath ?? '', absoluteTargetPath(target), options.path)
}

function linkIndex<T extends LinkTarget>(targets: readonly T[]) {
  return indexWorkspaceLinks(targets.map(target => ({
    item: target, path: absoluteTargetPath(target), type: target.kind ?? 'note',
  })))
}

export function resolveEditorTarget<T extends LinkTarget>(targets: readonly T[], raw: string, folder = '') {
  const href = splitWikilink(raw).target.split(/[?#]/, 1)[0].trim()
  return resolveWorkspaceLink(linkIndex(targets), folder, href).target?.item
}

// Picker targets are workspace snapshots. Reuse the same alias index as the
// user types, without caching mutable file lists used by live previews.
const pickerIndexes = new WeakMap<readonly WikilinkTarget[], ReturnType<typeof linkIndex<WikilinkTarget>>>()

export function resolvePickerTarget(targets: readonly WikilinkTarget[], href: string, folder = '') {
  let links = pickerIndexes.get(targets)
  if (!links) {
    links = linkIndex(targets)
    pickerIndexes.set(targets, links)
  }
  return resolveWorkspaceLink(links, folder, href.trim()).target?.item
}

export function resolveEditorLink(targets: WikilinkTarget[], raw: string, folder?: string, noteId?: string) {
  const { target: href } = splitWikilink(raw)
  const hash = href.indexOf('#')
  const target = hash === 0
    ? targets.find(item => item.kind === 'note' && item.id === noteId)
    : resolveEditorTarget(targets, raw, folder)
  if (target?.kind !== 'note' || hash < 0) return target
  const fragment = decodeLinkPath(href.slice(hash + 1)).trim()
  if (!fragment) return target
  return { ...target, label: target.label + '#' + fragment, url: target.url + '#' + encodeURIComponent(fragment) }
}

export function workspaceFiles(targets: EmbedTarget[], folder: string) {
  const links = linkIndex(targets)
  return (raw: string) => {
    const href = raw.replace(/^<|>$/g, '').split(/[?#]/, 1)[0]
    const file = resolveWorkspaceLink(links, folder, href).target?.item
    if (file?.kind === 'file' && /^\/api\/workspaces\/[\w-]+\/files\/[\w-]+\/content$/.test(file.url)) {
      return file
    }
  }
}

function absoluteTargetPath(target: LinkTarget) {
  if (target.kind === 'file') {
    return target.path || target.label
  }

  return target.path ? `${target.path}/${target.label}` : target.label
}

function formatLink(input: {
  embed: boolean
  label: string
  path: string
  syntax: LinkSyntax
}) {
  if (input.syntax === 'markdown') {
    const label = escapeMarkdownLabel(input.label)
    const href = encodeMarkdownHref(input.path)
    return input.embed ? `![${label}](${href})` : `[${label}](${href})`
  }

  return `${input.embed ? '!' : ''}[[${encodeWikilinkTarget(input.path)}]]`
}

function insertType(target: LinkTarget) {
  const extension = target.label.split('.').at(-1)?.toLowerCase()
  if (!extension || extension === target.label.toLowerCase()) return null
  return fileTypeForExtension(extension, target.contentType ?? null)?.insert ?? null
}

export function escapeMarkdownLabel(value: string) {
  return value.replace(/([\\[\]])/g, '\\$1')
}
