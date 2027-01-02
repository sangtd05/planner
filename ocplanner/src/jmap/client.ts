import { buildAuthHeaders, currentAuthorization, isAuthenticated } from './auth'

export interface JmapAccount {
  name: string
  isPersonal: boolean
  isReadOnly: boolean
  accountCapabilities: Record<string, Record<string, unknown>>
}

export interface JmapSession {
  capabilities: Record<string, Record<string, unknown>>
  accounts: Record<string, JmapAccount>
  primaryAccounts: Record<string, string>
  username: string
  apiUrl?: string
  uploadUrl?: string
  downloadUrl?: string
  state: string
}

export class JmapError extends Error {
  type: string
  status?: number
  detail?: string
  constructor(message: string, opts: { type?: string; status?: number; detail?: string } = {}) {
    super(message)
    this.name = 'JmapError'
    this.type = opts.type ?? 'error'
    this.status = opts.status
    this.detail = opts.detail
  }
}

const USER_STORAGE_KEY = 'planner.jmap.userId'
const CORE_CAPABILITY = 'urn:ietf:params:jmap:core'
let sessionPromise: Promise<JmapSession> | null = null
let cachedSession: JmapSession | null = null
let cachedAccountId = ''

function pageOrigin(): string {
  return globalThis.location?.origin ?? 'http://localhost'
}

function jmapEndpoint(path: string): string {
  return `${pageOrigin()}${path}`
}

function loadStoredUserId(): string {
  try {
    return typeof localStorage === 'undefined' ? '' : localStorage.getItem(USER_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

function rememberUserId(userId: string): void {
  if (import.meta.env.MODE === 'test' || !userId || userId === 'shared') return
  try {
    localStorage.setItem(USER_STORAGE_KEY, userId)
  } catch {
    /* storage unavailable */
  }
}

export function resetJmapClient(): void {
  sessionPromise = null
  cachedSession = null
  cachedAccountId = ''
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(USER_STORAGE_KEY)
  } catch {
    /* storage unavailable */
  }
}

export function resetDAVClient(): void {
  resetJmapClient()
}

export function jmapUserId(): string {
  if (cachedAccountId) return cachedAccountId
  const stored = loadStoredUserId()
  if (stored) return stored
  return getStalwartCredentialsEmail() || 'shared'
}

function getStalwartCredentialsEmail(): string {
  try {
    const raw = typeof localStorage === 'undefined' ? '' : localStorage.getItem('planner.stalwart.auth') || ''
    if (!raw) return ''
    const parsed = JSON.parse(raw) as { email?: string }
    return parsed.email || ''
  } catch {
    return ''
  }
}

export function davUserId(): string {
  return jmapUserId()
}

export function fetchJmapSession(force = false): Promise<JmapSession> {
  if (!force && cachedSession) return Promise.resolve(cachedSession)
  if (!force && sessionPromise) return sessionPromise
  sessionPromise = (async () => {
    if (!isAuthenticated()) {
      throw new JmapError('Not signed in', { type: 'unauthorized', status: 401 })
    }
    const resp = await fetch(jmapEndpoint('/jmap/session'), {
      method: 'GET',
      headers: buildAuthHeaders({ Accept: 'application/json' }),
      credentials: 'include',
      cache: 'no-store'
    })
    const text = await resp.text()
    let data: JmapSession | null = null
    try {
      data = text ? (JSON.parse(text) as JmapSession) : null
    } catch {
      data = null
    }
    if (resp.status === 401 || resp.status === 403) {
      throw new JmapError('Unauthorized', { type: 'unauthorized', status: resp.status })
    }
    if (!resp.ok) {
      throw new JmapError(`JMAP session failed: ${resp.status}`, {
        type: resp.status === 404 || resp.status === 405 ? 'not-configured' : 'error',
        status: resp.status,
        detail: text.slice(0, 200)
      })
    }
    if (!data || !data.accounts || Object.keys(data.accounts).length === 0) {
      throw new JmapError('JMAP session has no account', {
        type: 'unauthorized',
        status: resp.status
      })
    }
    cachedSession = data
    rememberedAccountFor(data)
    return data
  })().catch((err) => {
    sessionPromise = null
    throw err
  })
  return sessionPromise
}

function rememberedAccountFor(session: JmapSession): string {
  const caps = ['urn:ietf:params:jmap:calendars', 'urn:ietf:params:jmap:contacts']
  for (const cap of caps) {
    const id = session.primaryAccounts?.[cap]
    if (id && session.accounts[id]) {
      cachedAccountId = id
      rememberUserId(id)
      return id
    }
  }
  for (const [id, account] of Object.entries(session.accounts)) {
    if (account.accountCapabilities?.['urn:ietf:params:jmap:calendars']) {
      cachedAccountId = id
      rememberUserId(id)
      return id
    }
  }
  const first = Object.keys(session.accounts)[0] || ''
  cachedAccountId = first
  rememberUserId(first)
  return first
}

export async function ensureJmapReady(): Promise<boolean> {
  try {
    await fetchJmapSession()
    return true
  } catch {
    return false
  }
}

export async function jmapAccountId(): Promise<string> {
  await fetchJmapSession()
  return cachedAccountId
}

function usingCapabilities(session: JmapSession, extra: string[] = []): string[] {
  const available = new Set(Object.keys(session.capabilities || {}))
  const wanted = [
    CORE_CAPABILITY,
    'urn:ietf:params:jmap:calendars',
    'urn:ietf:params:jmap:contacts',
    'urn:ietf:params:jmap:calendars:parse',
    'urn:ietf:params:jmap:contacts:parse',
    'urn:ietf:params:jmap:metadata',
    ...extra
  ]
  return wanted.filter((cap, index) => wanted.indexOf(cap) === index && available.has(cap))
}

export async function jmapRequest(
  methodCalls: Array<[string, Record<string, unknown>, string]>,
  opts: { keepalive?: boolean } = {}
): Promise<Array<[string, Record<string, unknown>, string]>> {
  const session = await fetchJmapSession()
  const resp = await fetch(jmapEndpoint('/jmap/'), {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({
      using: usingCapabilities(session),
      methodCalls
    }),
    ...(opts.keepalive ? { keepalive: true } : {})
  })
  const text = await resp.text()
  let data: {
    methodResponses?: Array<[string, Record<string, unknown>, string]>
    type?: string
    status?: number
    detail?: string
  }
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new JmapError(`JMAP request failed: ${resp.status}`, { status: resp.status })
  }
  if (resp.status === 401 || resp.status === 403) {
    throw new JmapError('Unauthorized', { type: 'unauthorized', status: resp.status })
  }
  if (!resp.ok) {
    throw new JmapError(data.detail || `JMAP request failed: ${resp.status}`, {
      type: data.type ?? 'error',
      status: resp.status,
      detail: data.detail
    })
  }
  if (!Array.isArray(data.methodResponses)) {
    throw new JmapError('Malformed JMAP response')
  }
  return data.methodResponses
}

export async function jmapCall(
  method: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const responses = await jmapRequest([[method, args, '0']])
  const first = responses.find((entry) => entry[2] === '0') ?? responses[0]
  if (!first) throw new JmapError(`${method} returned no response`)
  if (first[0] === 'error') {
    const err = first[1] || {}
    throw new JmapError(String(err.description || err.type || `${method} failed`), {
      type: String(err.type || 'error'),
      detail: typeof err.description === 'string' ? err.description : undefined
    })
  }
  return first[1] || {}
}

export async function jmapUpload(content: string | Blob, contentType: string): Promise<string> {
  const accountId = await jmapAccountId()
  const body = typeof content === 'string' ? content : content
  const resp = await fetch(jmapEndpoint(`/jmap/upload/${accountId}/`), {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': contentType }),
    credentials: 'include',
    cache: 'no-store',
    body
  })
  if (!resp.ok) {
    const text = await resp.text()
    throw new JmapError(`Blob upload failed: ${resp.status}`, {
      status: resp.status,
      detail: text.slice(0, 200)
    })
  }
  const data = (await resp.json()) as { blobId?: string }
  if (!data.blobId) throw new JmapError('Blob upload returned no blobId')
  return data.blobId
}

export async function jmapDownload(
  blobId: string,
  name: string,
  accept = 'application/octet-stream'
): Promise<Response> {
  const accountId = await jmapAccountId()
  return fetch(
    jmapEndpoint(
      `/jmap/download/${accountId}/${encodeURIComponent(blobId)}/${encodeURIComponent(name)}?accept=${encodeURIComponent(accept)}`
    ),
    {
      method: 'GET',
      headers: buildAuthHeaders({ Accept: accept }),
      credentials: 'include',
      cache: 'no-store'
    }
  )
}

export async function jmapGetState(dataType: string): Promise<string> {
  const accountId = await jmapAccountId()
  const response = await jmapCall(`${dataType}/get`, { accountId, ids: [] })
  return String(response.state ?? '')
}

export function buildDAVHeaders(headers?: HeadersInit, defaults?: HeadersInit): Headers {
  return buildAuthHeaders(headers, defaults)
}

const SAFE_RESOURCE_NAME = /^[A-Za-z0-9._@-]+$/

async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  let h1 = 0x811c9dc5
  let h2 = 0x9747b28c
  for (const byte of new TextEncoder().encode(text)) {
    h1 = ((h1 ^ byte) * 0x01000193) >>> 0
    h2 = ((h2 ^ byte) * 0x85ebca6b) >>> 0
  }
  return (
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0')
  ).slice(0, 64)
}

export function davResourceName(uid: string | undefined | null): Promise<string> {
  if (uid && SAFE_RESOURCE_NAME.test(uid)) return Promise.resolve(uid)
  return sha256Hex(uid ?? '')
}

export function currentAuthorizationHeader(): string {
  return currentAuthorization()
}
