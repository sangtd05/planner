import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({
  jmapCall: vi.fn(),
  jmapAccountId: vi.fn(async () => 'b')
}))

vi.mock('../../src/jmap/auth', () => ({
  isAuthenticated: () => true,
  watchAccessToken: (): (() => void) => () => undefined
}))

vi.mock('../../src/jmap/client', () => ({
  jmapCall: client.jmapCall,
  jmapAccountId: client.jmapAccountId
}))

import { resetSettingsStore, saveUserSettings } from '../../src/settings/settingsStore'

beforeEach(() => {
  resetSettingsStore()
  client.jmapCall.mockReset()
})

describe('JMAP settings persistence', () => {
  it('creates the vendor namespace as an object instead of patching a missing parent', async () => {
    client.jmapCall.mockImplementation(async (method: string, args: Record<string, unknown>) => {
      if (method === 'Calendar/get' && !args.ids) {
        return { list: [{ id: 'cal1', isDefault: true }] }
      }
      if (method === 'Calendar/get') {
        return { list: [{ id: 'cal1', privateMetadata: {} }] }
      }
      if (method === 'Calendar/set') {
        return { updated: { cal1: null } }
      }
      return {}
    })

    await saveUserSettings({ version: 1, calendar: { defaultCalendar: 'cal1' } })

    const setCall = client.jmapCall.mock.calls.find((call) => call[0] === 'Calendar/set')!
    const update = (setCall[1] as Record<string, unknown>).update as Record<
      string,
      Record<string, unknown>
    >
    expect(update.cal1['privateMetadata/sangtd.net']).toEqual({
      planner: {
        settings: JSON.stringify({ version: 1, calendar: { defaultCalendar: 'cal1' } })
      }
    })
    expect(update.cal1['privateMetadata/sangtd.net/planner/settings']).toBeUndefined()
  })

  it('preserves other fields of the vendor namespace and planner metadata', async () => {
    client.jmapCall.mockImplementation(async (method: string, args: Record<string, unknown>) => {
      if (method === 'Calendar/get' && !args.ids) {
        return { list: [{ id: 'cal1', isDefault: true }] }
      }
      if (method === 'Calendar/get') {
        return {
          list: [
            {
              id: 'cal1',
              privateMetadata: {
                'sangtd.net': { other: 'keep', planner: { legacy: 1 } }
              }
            }
          ]
        }
      }
      if (method === 'Calendar/set') {
        return { updated: { cal1: null } }
      }
      return {}
    })

    await saveUserSettings({ version: 1 })

    const setCall = client.jmapCall.mock.calls.find((call) => call[0] === 'Calendar/set')!
    const update = (setCall[1] as Record<string, unknown>).update as Record<
      string,
      Record<string, unknown>
    >
    expect(update.cal1['privateMetadata/sangtd.net']).toEqual({
      other: 'keep',
      planner: { legacy: 1, settings: JSON.stringify({ version: 1 }) }
    })
  })
})
