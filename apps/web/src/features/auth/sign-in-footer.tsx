import { cloudOrigin, desktop } from '@/lib/desktop'

export function SignInPolicies({ isDesktop, openLink }: {
  isDesktop: boolean
  openLink?: (url: string) => void
}) {
  if (!isDesktop && desktop()?.location.origin !== cloudOrigin) return null

  function link(label: string, href: string) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="underline decoration-[color-mix(in_oklab,currentColor_50%,transparent)] underline-offset-3 hover:text-foreground"
        onClick={openLink ? event => { event.preventDefault(); openLink(href) } : undefined}
      >
        {label}
      </a>
    )
  }

  return (
    <p className="text-center text-xs leading-4 text-balance text-muted-foreground">
      By continuing, you agree to our{' '}
      {link('Terms of Service', 'https://classy.md/terms')} and {link('Privacy Policy', 'https://classy.md/privacy')}.
    </p>
  )
}
