// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => ({ accessToken: 'test-token' })
}))

import {
  caldavProbeUrl,
  PROBE_TIMEOUT_MS,
  probeDav,
  probeOutcomeForStatus,
  resetConnectionProbe,
  useConnectionProbe,
  type ProbeOutcome
} from '../../src/composables/useConnectionProbe'

beforeEach(() => {
  resetConnectionProbe()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function sessionResponse(username = 'admin', accounts: Record<string, unknown> = { a: {} }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ username, accounts })
  }
}

describe('probeOutcomeForStatus', () => {
  it('maps statuses', () => {
    const cases: Array<[number | null | undefined, ProbeOutcome]> = [
      [200, 'ok'],
      [207, 'ok'],
      [404, 'not-configured'],
      [405, 'not-configured'],
      [502, 'unavailable'],
      [503, 'unavailable'],
      [504, 'unavailable'],
      [null, 'unavailable'],
      [undefined, 'unavailable'],
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [500, 'error'],
      [418, 'error']
    ]

    for (const [status, expected] of cases) {
      expect(probeOutcomeForStatus(status), `status ${status}`).toBe(expected)
    }
  })
})

describe('probeDav', () => {
  it('GETs the JMAP session endpoint and reports ok', async () => {
    const fetchMock = vi.fn(async () => sessionResponse())
    vi.stubGlobal('fetch', fetchMock)

    const result = await probeDav()

    expect(result).toEqual({ outcome: 'ok' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${window.location.origin}/jmap/session`)
    expect(url).toBe(caldavProbeUrl())
    expect(init.method).toBe('GET')
    expect(new Headers(init.headers).get('Accept')).toBe('application/json')
  })

  it('bounds the request so a hanging proxy cannot block the app forever', async () => {
    const fetchMock = vi.fn(async () => sessionResponse())
    vi.stubGlobal('fetch', fetchMock)

    await probeDav()

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(PROBE_TIMEOUT_MS).toBeGreaterThan(0)
  })

  it('keeps the HTTP status of a missing route', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })))

    expect(await probeDav()).toEqual({
      outcome: 'not-configured',
      status: 404,
      detail: 'HTTP 404'
    })
  })

  it('reports a dead proxy as unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))

    expect(await probeDav()).toMatchObject({ outcome: 'unavailable', status: 503 })
  })

  it('classifies a network failure as unavailable instead of throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )

    const result = await probeDav()

    expect(result.outcome).toBe('unavailable')
    expect(result.status).toBeUndefined()
    expect(result.detail).toContain('Failed to fetch')
  })

  it('requires an authenticated JMAP account', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sessionResponse('', {})))

    expect((await probeDav()).outcome).toBe('unauthorized')
  })
})

describe('useConnectionProbe', () => {
  it('starts pending and exposes the outcome after retest', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sessionResponse()))
    const { outcome, probing, retest, lastResult } = useConnectionProbe()

    expect(outcome.value).toBe('pending')
    expect(probing.value).toBe(false)
    expect(lastResult.value).toBeNull()

    const running = retest()
    expect(probing.value).toBe(true)
    await running

    expect(outcome.value).toBe('ok')
    expect(probing.value).toBe(false)
    expect(lastResult.value).toEqual({ outcome: 'ok' })
  })

  it('shares one request between concurrent retests', async () => {
    const fetchMock = vi.fn(async () => sessionResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { retest } = useConnectionProbe()

    await Promise.all([retest(), retest()])

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
