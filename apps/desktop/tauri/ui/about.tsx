import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import logo from '../../../../public/assets/logo.svg?inline'
import app from '../tauri.conf.json'

declare const __CLASSY_BUILD_DATE__: string

export function AboutEditor({ close }: { close: () => void }) {
  const built = new Date(__CLASSY_BUILD_DATE__)
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="w-72 gap-4 py-6 text-center">
        <DialogHeader className="items-center gap-1">
          <img alt="" className="mb-2 size-16" src={logo} />
          <DialogTitle>{app.productName}</DialogTitle>
          <DialogDescription>
            Version {app.version}
            <time className="block" dateTime={built.toISOString()}>
              Built {built.toLocaleDateString('en-US', { dateStyle: 'long' })}
            </time>
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">{app.bundle.copyright}</p>
      </DialogContent>
    </Dialog>
  )
}
