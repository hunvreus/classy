import type { AllowedFileCategories } from '@/lib/workspace/file-types'
import { Facet, StateEffect } from '@codemirror/state'
import type { EmbedTarget } from './link-format'

type PropertyUpload = {
  categories: AllowedFileCategories
  save: (file: File, image: boolean) => Promise<string | undefined>
}

export type PropertyOptions = {
  targets?: () => EmbedTarget[]
  upload?: PropertyUpload
  previews?: { files: boolean; links: boolean }
}

export type PropertyFiles = {
  previews?: PropertyOptions['previews']
  upload?: PropertyUpload
  resolve: (path: string) => EmbedTarget | undefined
  list?: () => EmbedTarget[]
  pick?: (image: boolean) => Promise<string | undefined>
}

export const propertyFiles = Facet.define<PropertyFiles, PropertyFiles | undefined>({
  combine(sources) {
    const local = sources.find(source => source.pick)
    return local ? { ...local, previews: sources.find(source => source.previews)?.previews } : sources[0]
  },
})

export const previewFilesChanged = StateEffect.define<void>()
