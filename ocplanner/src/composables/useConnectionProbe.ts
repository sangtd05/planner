import { ref, type Ref } from 'vue'
import { buildAuthHeaders } from '../jmap/auth'

export type ProbeOutcome = 'ok' | 'not-configured' | 'unavailable' | 'unauthorized' | 'error'
export type ProbeState = ProbeOutcome | 'pending'

export interface ProbeResult {
  outcome: ProbeOutcome
  status?: number
  detail?: string
}

export function probeOutcomeForStatus(status?: number | null): ProbeOutcome {
  if (status == null) return 'unavailable'
  if (status === 200 || status === 207) return 'ok'
  if (status === 404 || status === 405) return 'not-configured'
  if (status === 502 || status === 503 || status === 504) return 'unavailable'
  if (status === 401 || status === 403) return 'unauthorized'
  return 'error'
}

export function caldavProbeUrl(): string {
  const origin = globalThis.location?.origin ?? 'http://localhost'
  return `${origin}/jmap/session`
}

export const PROBE_TIMEOUT_MS = 10000

function probeSignal(): AbortSignal | undefined {
  try {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(PROBE_TIMEOUT_MS)
      : undefined
  } catch {
    return undefined
  }
}

export async function probeDav(): Promise<ProbeResult> {
  const url = caldavProbeUrl()
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: buildAuthHeaders({ Accept: 'application/json' }),
      credentials: 'include',
      cache: 'no-store',
      signal: probeSignal()
    })
    if (!resp.ok) {
      const outcome = probeOutcomeForStatus(resp.status)
      return { outcome, status: resp.status, detail: `HTTP ${resp.status}` }
    }
    let data: { accounts?: Record<string, unknown>; username?: string } | null = null
    try {
      data = await resp.json()
    } catch {
      return { outcome: 'error', status: resp.status, detail: 'Malformed JSON' }
    }
    if (!data || !data.accounts || Object.keys(data.accounts).length === 0 || !data.username) {
      return { outcome: 'unauthorized', status: resp.status, detail: 'No JMAP account' }
    }
    return { outcome: 'ok' }
  } catch (err) {
    return { outcome: 'unavailable', detail: err instanceof Error ? err.message : String(err) }
  }
}

const outcome = ref<ProbeState>('pending')
const lastResult = ref<ProbeResult | null>(null)
const probing = ref(false)
let inFlight: Promise<void> | null = null

export function resetConnectionProbe(): void {
  outcome.value = 'pending'
  lastResult.value = null
  probing.value = false
  inFlight = null
}

function retest(): Promise<void> {
  if (inFlight) return inFlight
  probing.value = true
  inFlight = probeDav()
    .then((result) => {
      lastResult.value = result
      outcome.value = result.outcome
    })
    .finally(() => {
      probing.value = false
      inFlight = null
    })
  return inFlight
}

export interface ConnectionProbe {
  outcome: Ref<ProbeState>
  probing: Ref<boolean>
  lastResult: Ref<ProbeResult | null>
  retest: () => Promise<void>
}

export function useConnectionProbe(): ConnectionProbe {
  return { outcome, probing, lastResult, retest }
}
