import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import packageJson from '../../../../../../package.json'
import logo from '../../../../../../public/assets/logo.svg?inline'
import { helpLinks } from './help-links'

const resources = [
  { label: 'Website', href: helpLinks.website },
  { label: 'Docs', href: helpLinks.docs },
  { label: 'Support', href: helpLinks.support },
]

type AboutDialogProps = {
  onOpenChange: (open: boolean) => void
  open: boolean
}

export function AboutDialog({ onOpenChange, open }: AboutDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="w-80 max-h-[90dvh] overflow-y-auto">
        <DialogHeader className="items-center gap-3 text-center">
          <img alt="" className="size-15" src={logo} />
          <DialogTitle>Classy</DialogTitle>
          <DialogDescription>
            Write and organize Markdown notes with your team and AI agents in real time.
          </DialogDescription>
        </DialogHeader>

        <dl className="divide-y rounded-lg border px-3 text-[13px]">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-muted-foreground">Version</dt>
            <dd className="tabular-nums">{packageJson.version}</dd>
          </div>
          {resources.map(({ label, href }) => (
            <div key={label} className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>
                <a
                  className="text-editor-link underline decoration-dotted decoration-editor-link/50 underline-offset-4 hover:decoration-solid hover:decoration-editor-link"
                  href={href}
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  {href.replace(/^(https:\/\/|mailto:)/, '')}
                </a>
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}
