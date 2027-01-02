import { jmapUserId } from '../jmap/client'

const CACHE_PREFIX = 'planner.cache.v1'
const MAX_ENTRY_CHARS = 2_400_000
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

interface CacheEnvelope<T> {
  at: number
  data: T
}

let storageOverride: Storage | null | undefined

function defaultStorage(): Storage | null {
  if (import.meta.env.MODE === 'test') return null
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function activeStorage(): Storage | null {
  return storageOverride !== undefined ? storageOverride : defaultStorage()
}

export function setCacheStorageForTests(storage: Storage | null | undefined): void {
  storageOverride = storage
}

function cacheKey(name: string): string {
  return `${CACHE_PREFIX}.${jmapUserId()}.${name}`
}

export function cacheRead<T>(name: string): T | null {
  const storage = activeStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(cacheKey(name))
    if (!raw) return null
    const parsed = JSON.parse(raw) as CacheEnvelope<T>
    if (!parsed || typeof parsed.at !== 'number' || !('data' in parsed)) return null
    if (Date.now() - parsed.at > CACHE_MAX_AGE_MS) return null
    return parsed.data
  } catch {
    return null
  }
}

export function cacheWrite<T>(name: string, data: T): void {
  const storage = activeStorage()
  if (!storage) return
  const key = cacheKey(name)
  try {
    const serialized = JSON.stringify({ at: Date.now(), data } satisfies CacheEnvelope<T>)
    if (serialized.length > MAX_ENTRY_CHARS) {
      storage.removeItem(key)
      return
    }
    storage.setItem(key, serialized)
  } catch {
    try {
      storage.removeItem(key)
    } catch {
      /* storage unavailable */
    }
  }
}

export function cacheRemove(name: string): void {
  const storage = activeStorage()
  if (!storage) return
  try {
    storage.removeItem(cacheKey(name))
  } catch {
    /* storage unavailable */
  }
}
