import { getCurrentScope, onScopeDispose } from 'vue'
import { davPropText, parseMultistatus } from './davXml'

export const CHANGE_MARKER_PROPS =
  '<cs:getctag xmlns:cs="http://calendarserver.org/ns/"/><d:sync-token/>'

export const DEFAULT_SYNC_INTERVAL_MS = 60000
export const FOCUS_CHECK_DELAY_MS = 1000

function normalizeHref(href: string): string {
  let path = href
  if (/^https?:\/\//i.test(href)) {
    try {
      path = new URL(href).pathname
    } catch {
      /* keep raw href */
    }
  }
  try {
    path = decodeURIComponent(path)
  } catch {
    /* keep raw path */
  }
  return path.replace(/\/+$/, '')
}

export function parseChangeMarker(xml: string, collectionUrl?: string): string {
  const responses = parseMultistatus(xml)
  if (responses.length === 0) return ''
  let target = responses[0]
  if (collectionUrl) {
    const wanted = normalizeHref(collectionUrl)
    const match = responses.find((resp) => normalizeHref(resp.href) === wanted)
    if (match) target = match
  }
  const ctag = davPropText(target.el, 'getctag')
  if (ctag) return `ctag:${ctag}`
  const syncToken = davPropText(target.el, 'sync-token')
  return syncToken ? `token:${syncToken}` : ''
}

export function fetchCtags(): Promise<Map<string, string>> {
  return Promise.resolve(new Map())
}

export interface CollectionSyncOptions {
  getCollections: () => string[]
  onChanged: (changedUrls: string[]) => void | Promise<void>
  fetchMarkers?: (urls: string[]) => Promise<Map<string, string>>
  intervalMs?: number
}

export interface CollectionSync {
  check: () => Promise<void>
  markSynced: (urls?: string[]) => Promise<void>
  start: () => void
  stop: () => void
}

export function useCollectionSync({
  getCollections,
  onChanged,
  fetchMarkers,
  intervalMs = DEFAULT_SYNC_INTERVAL_MS
}: CollectionSyncOptions): CollectionSync {
  const markers = new Map<string, string>()
  let inFlight: Promise<void> | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let focusTimer: ReturnType<typeof setTimeout> | null = null
  let lastFocusCheckAt = 0
  let running = false

  function documentVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState === 'visible'
  }

  async function readMarkers(urls: string[]): Promise<Map<string, string>> {
    if (urls.length === 0) return new Map()
    if (fetchMarkers) {
      try {
        return await fetchMarkers(urls)
      } catch (err) {
        console.warn('[planner] collection marker fetch failed:', err)
        return new Map()
      }
    }
    return fetchCtags()
  }

  async function runCheck(): Promise<void> {
    const collections = getCollections()
    if (collections.length === 0) return
    const fresh = await readMarkers(collections)
    for (const url of Array.from(markers.keys())) {
      if (!collections.includes(url)) markers.delete(url)
    }
    const changed: string[] = []
    for (const [url, marker] of fresh) {
      const previous = markers.get(url)
      markers.set(url, marker)
      if (previous !== undefined && previous !== marker) changed.push(url)
    }
    if (changed.length === 0) return
    try {
      await onChanged(changed)
    } catch (err) {
      console.error('[planner] collection sync onChange failed:', err)
    }
  }

  function check(): Promise<void> {
    if (inFlight) return inFlight
    inFlight = runCheck().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  async function markSynced(urls?: string[]): Promise<void> {
    if (inFlight) await inFlight
    const targets = urls?.length ? urls : getCollections()
    if (targets.length === 0) return
    const fresh = await readMarkers(targets)
    for (const [url, marker] of fresh) markers.set(url, marker)
  }

  function clearFocusTimer(): void {
    if (focusTimer !== null) {
      clearTimeout(focusTimer)
      focusTimer = null
    }
  }

  function scheduleCheck(): void {
    if (!running || !documentVisible()) return
    if (focusTimer !== null) return
    const run = () => {
      focusTimer = null
      lastFocusCheckAt = Date.now()
      void check()
    }
    const elapsed = Date.now() - lastFocusCheckAt
    if (elapsed >= FOCUS_CHECK_DELAY_MS) {
      run()
      return
    }
    focusTimer = setTimeout(run, FOCUS_CHECK_DELAY_MS - elapsed)
  }

  function onFocus(): void {
    scheduleCheck()
  }

  function onVisibilityChange(): void {
    scheduleCheck()
  }

  function start(): void {
    if (running) return
    running = true
    pollTimer = setInterval(() => {
      if (documentVisible()) void check()
    }, intervalMs)
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus)
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
  }

  function stop(): void {
    running = false
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    clearFocusTimer()
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  start()
  if (getCurrentScope()) onScopeDispose(stop)

  return { check, markSynced, start, stop }
}
