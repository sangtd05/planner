import { useAuthStore } from '@opencloud-eu/web-pkg'
import { watch } from 'vue'

const STALWART_AUTH_KEY = 'planner.stalwart.auth'
export { STALWART_AUTH_KEY }

export interface StalwartCredentials {
  email: string
  authorization: string
}

let stalwartCache: StalwartCredentials | null = null

function encodeBasic(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(value, 'utf8').toString('base64')
}

export function setStalwartCredentials(email: string, password: string): void {
  const cleanEmail = email.trim()
  const authorization = `Basic ${encodeBasic(`${cleanEmail}:${password}`)}`
  try {
    localStorage.setItem(STALWART_AUTH_KEY, JSON.stringify({ email: cleanEmail, authorization }))
  } catch {
    /* storage unavailable */
  }
  stalwartCache = { email: cleanEmail, authorization }
}

export function clearStalwartCredentials(): void {
  try {
    localStorage.removeItem(STALWART_AUTH_KEY)
  } catch {
    /* storage unavailable */
  }
  stalwartCache = null
}

export function getStalwartCredentials(): StalwartCredentials | null {
  if (stalwartCache) return stalwartCache
  try {
    const raw = typeof localStorage === 'undefined' ? '' : localStorage.getItem(STALWART_AUTH_KEY) || ''
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StalwartCredentials>
    if (!parsed.email || !parsed.authorization) return null
    stalwartCache = { email: parsed.email, authorization: parsed.authorization }
    return stalwartCache
  } catch {
    return null
  }
}

export function hasStalwartCredentials(): boolean {
  return getStalwartCredentials() !== null
}

export function accessTokenValue(): string {
  try {
    return useAuthStore()?.accessToken ?? ''
  } catch {
    return ''
  }
}

export function hasAuthStore(): boolean {
  try {
    return Boolean(useAuthStore())
  } catch {
    return false
  }
}

function currentBearerToken(): string {
  const token = accessTokenValue()
  if (!token) return ''
  return token.startsWith('Bearer ') ? token : `Bearer ${token}`
}

export function currentAuthorization(): string {
  const stored = getStalwartCredentials()
  if (stored) return stored.authorization
  return currentBearerToken()
}

export function isAuthenticated(): boolean {
  return currentAuthorization() !== ''
}

export function watchAccessToken(onToken: (token: string) => void): () => void {
  try {
    const auth = useAuthStore()
    if (!auth) return () => undefined
    return watch(
      () => auth.accessToken as string,
      (token) => {
        if (token) onToken(token)
      },
      { immediate: true }
    )
  } catch {
    return () => undefined
  }
}

export function buildAuthHeaders(headers?: HeadersInit, defaults?: HeadersInit): Headers {
  const result = new Headers(defaults)
  if (headers) {
    new Headers(headers).forEach((value, key) => result.set(key, value))
  }
  const token = currentAuthorization()
  if (token && !result.has('Authorization')) {
    result.set('Authorization', token)
  }
  return result
}
