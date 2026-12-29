// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => ({ accessToken: 'opencloud-token' })
}))

import {
  buildDAVHeaders,
  clearStalwartCredentials,
  getStalwartCredentials,
  setStalwartCredentials
} from '../../src/composables/useDAVClient'

afterEach(() => {
  clearStalwartCredentials()
  localStorage.clear()
})

describe('Stalwart credentials', () => {
  it('uses basic auth from the stored Stalwart account before the host token', () => {
    setStalwartCredentials('user@example.test', 'app-password')

    const headers = buildDAVHeaders()
    expect(headers.get('Authorization')).toBe(
      `Basic ${btoa('user@example.test:app-password')}`
    )
    expect(getStalwartCredentials()?.email).toBe('user@example.test')
  })

  it('persists basic auth across module cache clears', () => {
    setStalwartCredentials('user@example.test', 'app-password')
    const raw = localStorage.getItem('planner.stalwart.auth')
    expect(raw).toContain('Basic')
  })

  it('falls back to the host token without Stalwart credentials', () => {
    expect(buildDAVHeaders().get('Authorization')).toBe('Bearer opencloud-token')
  })
})
