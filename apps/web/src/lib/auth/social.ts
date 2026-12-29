type Provider = 'google' | 'github'
type SignInBridge = {
  postMessage: (input: { provider: Provider, challenge: string } | { action: 'cancel', challenge: string }) => Promise<string | null>
}
type DesktopBridge = {
  classyDesktopSignIn?: SignInBridge
  webkit?: { messageHandlers?: { classySignIn?: SignInBridge } }
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export type BrowserWait = { cancel: () => void }

export function desktopSignInBridge() {
  const desktop = window as Window & DesktopBridge
  return desktop.classyDesktopSignIn ?? desktop.webkit?.messageHandlers?.classySignIn
}

export async function signInWithProvider(provider: Provider, callbackURL: string, onWait: (wait: BrowserWait | null) => void) {
  const bridge = desktopSignInBridge()
  if (!bridge) {
    const { authClient } = await import('./client')
    const result = await authClient.signIn.social({ provider, callbackURL })
    if (result.error) throw new Error(result.error.message ?? 'Sign-in failed.')
    return
  }
  const verifier = hex(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const result = bridge.postMessage({ provider, challenge })
  onWait({
    cancel() {
      void bridge.postMessage({ action: 'cancel', challenge }).catch(() => {
        // The original request still owns the timeout and error message.
      })
    },
  })
  const code = await result.finally(() => onWait(null))
  if (code === null) return false
  const response = await fetch('/api/auth/desktop/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, verifier }),
  })
  if (!response.ok) throw new Error('Desktop sign-in expired or belongs to another account.')
  const target = new URL(callbackURL, window.location.origin)
  window.location.assign(target.origin === window.location.origin ? target.href : '/')
}
