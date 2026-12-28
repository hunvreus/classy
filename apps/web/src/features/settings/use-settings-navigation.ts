import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useEffect, useMemo, useState, type MouseEvent } from 'react'

import { loadLastAppPath, workspaceRoute } from '@/lib/app-navigation'
import { listUserExports } from '@/lib/exports/api'
import { markPerf, timePerf } from '@/lib/perf'
import { loadProfile } from '@/lib/profile/api'
import { NOTE_QUERY_STALE_TIME_MS, queryKeys } from '@/lib/query'
import { listWorkspaces, loadNote, loadWorkspaceById, loadWorkspaceEntries, loadWorkspaceSettings } from '@/lib/workspace/api'
import type { WorkspaceSummary } from '@/lib/workspace/types'
import type { SettingsPath } from './settings-navigation'

export function useSettingsNavigation(handle: string | null, workspaces: WorkspaceSummary[] | undefined, pathname: string) {
  const client = useQueryClient()
  const router = useRouter()
  const navigate = useNavigate()
  const [href, setHref] = useState('/')
  const [returningToApp, setReturningToApp] = useState(false)
  const route = useMemo(() => workspaceRoute(href), [href])
  const hash = useRouterState({ select: state => state.location.hash })
  useSettingsHashScroll(hash, pathname)

  useEffect(() => {
    setHref(loadLastAppPath() ?? '/')
  }, [handle, workspaces])

  useEffect(() => {
    if (!route) return
    void timePerf('settings.back-route.preload', { href }, () => router.preloadRoute(route)).catch(() => {})
  }, [route, href, router])

  useEffect(() => {
    if (!route) return
    const workspace = workspaces?.find(item => item.handle === route.params.workspaceHandle)
    if (!workspace) return
    const workspaceId = workspace.id
    const noteId = 'noteId' in route.params ? route.params.noteId : undefined
    void timePerf('settings.back-data.preload', { href, workspaceId }, () => Promise.all([
      client.prefetchQuery({
        queryFn: () => loadWorkspaceById(workspaceId),
        queryKey: queryKeys.workspaceView(workspaceId),
      }),
      client.prefetchQuery({
        queryFn: () => loadWorkspaceEntries(workspaceId),
        queryKey: queryKeys.workspaceEntries(workspaceId),
      }),
      noteId && client.prefetchQuery({
        queryFn: () => loadNote(workspaceId, noteId),
        queryKey: queryKeys.note(workspaceId, noteId),
        staleTime: NOTE_QUERY_STALE_TIME_MS,
      }),
    ])).catch(() => {})
  }, [client, href, route, workspaces])

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    markPerf('settings.back-to-app', { href })
    setReturningToApp(true)
    void navigate({ href }).catch(() => setReturningToApp(false))
  }

  function prefetch<T>(key: readonly string[], name: string, load: () => Promise<T>, source = 'nav') {
    void client.prefetchQuery({
      queryKey: key,
      queryFn: () => timePerf('settings.prefetch.' + name, { source }, load),
    })
  }

  function preloadWorkspace(workspaceId: string) {
    void router.preloadRoute({ params: { workspaceId }, to: '/settings/workspaces/$workspaceId' }).catch(() => {})
    void client.prefetchQuery({
      queryKey: queryKeys.workspaceSettings(workspaceId),
      queryFn: () => timePerf('settings.prefetch.workspace-detail', { workspaceId }, () => loadWorkspaceSettings(workspaceId)),
    })
  }

  function preload(to: SettingsPath) {
    if (to === '/settings/connections') return
    void router.preloadRoute({ to }).catch(() => {})
    switch (to) {
      case '/settings/workspaces': return prefetch(queryKeys.workspaces(), 'workspaces', listWorkspaces)
      case '/settings/exports': return prefetch(queryKeys.userExports(), 'exports', listUserExports)
      case '/settings/account': return prefetch(queryKeys.profile(), 'profile', loadProfile)
      case '/settings/preferences': return prefetch(queryKeys.profile(), 'profile', loadProfile, 'preferences-nav')
    }
  }

  return {
    back: { href, onClick },
    returningToApp,
    preloadWorkspace,
    preload,
  }
}

function useSettingsHashScroll(hash: string | null, pathname: string) {
  useEffect(() => {
    const raw = hash?.replace(/^#/, '')
    if (!raw) return
    let id = raw
    try {
      id = decodeURIComponent(raw)
    } catch {
      // Malformed escapes may be literal characters in an element ID.
    }

    function scroll() {
      const target = document.getElementById(id)
      target?.scrollIntoView({ block: 'start' })
      return Boolean(target)
    }

    if (scroll()) return
    // The target section can mount after the route has loaded its settings.
    const observer = new MutationObserver(() => { if (scroll()) stop() })
    const timeout = window.setTimeout(stop, 5000)
    function stop() {
      window.clearTimeout(timeout)
      observer.disconnect()
    }
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['id'] })
    return stop
  }, [hash, pathname])
}
