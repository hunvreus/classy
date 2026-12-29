import { scheduleOfflineInstall } from './lib/offline/install'
import { accountId } from './lib/offline/storage'
import { drainUploads } from './lib/offline/uploads'
import { RouterProvider } from '@tanstack/react-router'
import { createRoot } from 'react-dom/client'
import { getRouter } from './router'
import { signOut } from './lib/auth/session'
import { listenForDesktopSettings } from './lib/desktop'
import { applyTheme, readStoredTheme } from './lib/theme'
import './styles.css'

applyTheme(readStoredTheme())
const root = document.getElementById('root')
if (!root) throw new Error('Missing application root')
const router = getRouter()
listenForDesktopSettings(href => void router.navigate({ href }), () => signOut('/login'))
createRoot(root).render(<RouterProvider router={router} />)

if (import.meta.env.PROD) scheduleOfflineInstall()

// A previous local preview may still control this origin when switching to Vite.
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistration('/').then(registration=>{
    if (registration?.active?.scriptURL === location.origin + '/sw.js') return registration.unregister()
  }).catch(error=>console.warn('Offline cleanup failed',error))
}

function resumeOfflineWork() {
  void drainUploads()
  if (navigator.onLine && accountId() && Object.keys(localStorage).some(key => key.startsWith('classy-draft-'))) {
    void import('./lib/offline/drafts').then(({ syncOtherDrafts }) => syncOtherDrafts())
  }
}

window.addEventListener('online', resumeOfflineWork)
resumeOfflineWork()
