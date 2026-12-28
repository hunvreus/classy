import { useMemo, useState } from 'react'
import { ChevronsUpDown, Folder as FolderIcon, Home as HomeIcon } from '@/components/icons'

import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { Folder } from '@/lib/workspace/types'

type FolderDestinationPickerProps = {
  disabledFolderIds?: Set<string>
  folders: Array<Folder>
  onValueChange: (value: string | null) => void
  rootDisabled?: boolean
  value: string | null
}

export function FolderDestinationPicker({
  disabledFolderIds = new Set(),
  folders,
  onValueChange,
  rootDisabled = false,
  value,
}: FolderDestinationPickerProps) {
  const [open, setOpen] = useState(false)
  const options = useMemo(() => buildDestinationOptions(folders, disabledFolderIds, rootDisabled), [disabledFolderIds, folders, rootDisabled])
  const selected = options.find((option) => option.id === value) ?? options[0]

  return (
    <DestinationPicker
      onOpenChange={setOpen}
      onValueChange={onValueChange}
      open={open}
      options={options}
      value={selected}
    />
  )
}

function DestinationPicker({
  onOpenChange,
  onValueChange,
  open,
  options,
  value,
}: {
  onOpenChange: (open: boolean) => void
  onValueChange: (value: string | null) => void
  open: boolean
  options: Array<DestinationOption>
  value: DestinationOption
}) {
  const [query, setQuery] = useState('')
  const rootOption = options.find((option) => option.id === null)
  const folderOptions = options.filter((option) => option.id !== null)
  const showRootGroup = rootOption && query.trim() === ''

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          aria-expanded={open}
          className="h-auto min-h-8 w-full justify-between px-2 py-1.5 text-left font-normal"
          role="combobox"
          title={destinationPath(value)}
          type="button"
          variant="outline"
        >
          <span className="min-w-0">
            <span className="flex min-w-0 items-center gap-1.5">
              <DestinationIcon option={value} />
              <span className="truncate">{destinationLabel(value)}</span>
            </span>
          </span>
          <ChevronsUpDown data-icon="inline-end" className="ml-2 size-4 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) gap-0 p-0" portal={false}>
        <Command>
          <CommandInput onValueChange={setQuery} placeholder="Search folders..." value={query} />
          <CommandList>
            <CommandEmpty className="text-muted-foreground">
              {query.trim() ? 'No matching folders' : 'No folders yet'}
            </CommandEmpty>
            {showRootGroup ? (
              <CommandGroup>
                <DestinationCommandItem
                  onOpenChange={onOpenChange}
                  onValueChange={onValueChange}
                  option={rootOption}
                  selected={rootOption.id === value.id}
                />
              </CommandGroup>
            ) : null}
            {showRootGroup ? <CommandSeparator /> : null}
            <CommandGroup>
              {folderOptions.map((option) => (
                <DestinationCommandItem
                  key={option.value}
                  onOpenChange={onOpenChange}
                  onValueChange={onValueChange}
                  option={option}
                  selected={option.id === value.id}
                />
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function DestinationCommandItem({
  onOpenChange,
  onValueChange,
  option,
  selected,
}: {
  onOpenChange: (open: boolean) => void
  onValueChange: (value: string | null) => void
  option: DestinationOption
  selected: boolean
}) {
  return (
    <CommandItem
      className="items-start"
      data-checked={selected}
      disabled={option.disabled}
      keywords={destinationKeywords(option)}
      onSelect={() => {
        onValueChange(option.id)
        onOpenChange(false)
      }}
      value={destinationPath(option)}
    >
      <DestinationIcon option={option} />
      <span className="min-w-0">
        <span className="block truncate">{destinationLabel(option)}</span>
        {option.parentPath ? (
          <span className="block truncate text-xs text-muted-foreground">/{option.parentPath}</span>
        ) : null}
      </span>
    </CommandItem>
  )
}

function DestinationIcon({ option }: { option: DestinationOption }) {
  if (option.id === null) {
    return <HomeIcon data-icon="inline-start" className="mt-0.5 size-4 text-muted-foreground" />
  }

  return <FolderIcon data-icon="inline-start" className="mt-0.5 size-4 text-muted-foreground" />
}

type DestinationOption = {
  disabled: boolean
  id: string | null
  label: string
  parentPath: string
  value: string
}

function buildDestinationOptions(folders: Array<Folder>, disabledFolderIds: Set<string>, rootDisabled: boolean): Array<DestinationOption> {
  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  return [
    { disabled: rootDisabled, id: null, label: '', parentPath: '', value: '/' },
    ...folders
      .filter((folder) => !folder.deletedAt)
      .map((folder) => ({
        disabled: disabledFolderIds.has(folder.id),
        id: folder.id,
        label: folder.name,
        parentPath: parentPathForFolder(folder, folderById),
        value: folder.id,
      }))
      .sort((first, second) => destinationSortKey(first).localeCompare(destinationSortKey(second))),
  ]
}

function destinationLabel(option: DestinationOption) {
  return option.id === null ? 'Root' : option.label
}

function destinationKeywords(option: DestinationOption) {
  if (option.id === null) {
    return ['/']
  }

  return [option.label, destinationPath(option)].filter(Boolean)
}

function parentPathForFolder(folder: Folder, folderById: Map<string, Folder>) {
  const names: Array<string> = []
  let cursorId = folder.parentFolderId
  const seen = new Set<string>()

  while (cursorId && !seen.has(cursorId)) {
    seen.add(cursorId)
    const parent = folderById.get(cursorId)
    if (!parent) break
    names.unshift(parent.name)
    cursorId = parent.parentFolderId
  }

  return names.join(' / ')
}

function destinationSortKey(option: DestinationOption) {
  return `${option.parentPath} / ${option.label}`.toLowerCase()
}

function destinationPath(option: DestinationOption) {
  if (option.id === null) {
    return '/'
  }

  return `/${[option.parentPath, option.label].filter(Boolean).join('/')}`
}
