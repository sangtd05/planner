import { jmapAccountId, jmapCall } from '../jmap/client'
import { createJmapCollection, normalizeDavColor } from './useCalendarService'
import { normalizeColor } from './colorUtils'

export function normalizeHexColor(value: string): string | null {
  return normalizeColor(value)?.toUpperCase() ?? null
}

export function buildRenameBody(displayName: string): string {
  return displayName
}

export function buildColorBody(color: string): string {
  const hex = normalizeHexColor(color)
  if (!hex) throw new Error(`Invalid calendar color: ${color}`)
  return hex
}

export interface ProppatchResult {
  ok: boolean
  failed: string[]
}

export function parseProppatchResponse(): ProppatchResult {
  return { ok: true, failed: [] }
}

function checkUpdated(
  response: Record<string, unknown>,
  id: string,
  action: string
): void {
  const updated = response.updated as Record<string, unknown> | undefined
  if (updated && id in updated) return
  const notUpdated = response.notUpdated as Record<string, Record<string, unknown>> | undefined
  const fail = notUpdated?.[id]
  throw new Error(String(fail?.description || fail?.type || `${action} failed`))
}

export async function renameCollection(
  id: string,
  displayName: string,
  kind: 'calendar' | 'addressbook' = 'calendar'
): Promise<void> {
  const name = displayName.trim()
  if (!name) throw new Error('Display name must not be empty')
  const accountId = await jmapAccountId()
  const method = kind === 'addressbook' ? 'AddressBook/set' : 'Calendar/set'
  const response = await jmapCall(method, { accountId, update: { [id]: { name } } })
  checkUpdated(response, id, 'Rename collection')
}

export async function setCollectionColor(id: string, color: string): Promise<void> {
  const hex = normalizeDavColor(color)
  const accountId = await jmapAccountId()
  const response = await jmapCall('Calendar/set', { accountId, update: { [id]: { color: hex } } })
  checkUpdated(response, id, 'Set calendar color')
}

export async function deleteCollection(
  id: string,
  kind: 'calendar' | 'addressbook' = 'calendar'
): Promise<void> {
  const accountId = await jmapAccountId()
  if (kind === 'addressbook') {
    const response = await jmapCall('AddressBook/set', {
      accountId,
      destroy: [id],
      onDestroyRemoveContents: true
    })
    const destroyed = Array.isArray(response.destroyed) ? response.destroyed.map(String) : []
    if (!destroyed.includes(id)) {
      const notDestroyed = response.notDestroyed as Record<string, Record<string, unknown>> | undefined
      const fail = notDestroyed?.[id]
      if (fail && fail.type !== 'notFound') throw new Error(String(fail.description || fail.type))
    }
    return
  }
  const response = await jmapCall('Calendar/set', {
    accountId,
    destroy: [id],
    onDestroyRemoveEvents: true
  })
  const destroyed = Array.isArray(response.destroyed) ? response.destroyed.map(String) : []
  if (!destroyed.includes(id)) {
    const notDestroyed = response.notDestroyed as Record<string, Record<string, unknown>> | undefined
    const fail = notDestroyed?.[id]
    if (fail && fail.type !== 'notFound') throw new Error(String(fail.description || fail.type))
  }
}

export function createCalendar(name: string, color?: string): Promise<string> {
  const displayName = name.trim()
  if (!displayName) return Promise.reject(new Error('Display name must not be empty'))
  return createJmapCollection('calendar', displayName, color)
}

export function createAddressBook(name: string): Promise<string> {
  const displayName = name.trim()
  if (!displayName) return Promise.reject(new Error('Display name must not be empty'))
  return createJmapCollection('addressbook', displayName)
}
