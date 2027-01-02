import { computed, ref, type Ref } from 'vue'
import { JmapError, jmapAccountId, jmapCall, jmapGetState, jmapUpload, jmapUserId } from '../jmap/client'
import { jmapGetObjects, jmapQueryIds } from '../jmap/query'
import {
  CALENDAR_EVENT_PROPERTIES,
  eventToJscalCreate,
  eventToJscalPatch,
  jscalendarToEvent,
  type JmapObject
} from '../jmap/jscalendar'
import { DEFAULT_CALENDAR_COLOR, normalizeColor } from './colorUtils'
import { buildIcs } from '../ics/icsPatch'
import { getLocalTimeZone } from '../ics/datetime'
import type { CalendarCollection, CalendarEvent } from '../types'

export { formatDate, formatDateTime, getLocalTimeZone, zonedWallClockToDate } from '../ics/datetime'
export { parseIcsToEvent } from '../ics/vevent'
export { addExdateToIcs, buildIcs, patchIcs, upsertRecurrenceOverrideIcs } from '../ics/icsPatch'
export { expandRecurringEvents } from '../ics/recurrence'

export function normalizeDavColor(raw?: string | null): string {
  const value = (raw ?? '').trim()
  if (/^#[0-9A-Fa-f]{4}$/.test(value)) {
    return `#${value
      .slice(1, 4)
      .split('')
      .map((c) => c + c)
      .join('')}`.toUpperCase()
  }
  return normalizeColor(raw)?.toUpperCase() ?? DEFAULT_CALENDAR_COLOR
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function formatIfMatch(etag: string): string {
  if (etag === '*' || etag.startsWith('"') || etag.startsWith('W/"')) return etag
  return `"${etag}"`
}

export interface TimeRange {
  start: Date
  end: Date
}

function throwSetError(response: Record<string, unknown>, clientId: string, fallback: string): void {
  const notCreated = response.notCreated as Record<string, Record<string, unknown>> | undefined
  const error = notCreated?.[clientId]
  if (error) {
    const description = typeof error.description === 'string' ? error.description : ''
    const type = typeof error.type === 'string' ? error.type : 'error'
    throw new JmapError(description || type || fallback, { type, detail: description })
  }
  throw new JmapError(fallback)
}

function throwUpdateError(response: Record<string, unknown>, id: string, fallback: string): void {
  const notUpdated = response.notUpdated as Record<string, Record<string, unknown>> | undefined
  const error = notUpdated?.[id]
  if (error) {
    const description = typeof error.description === 'string' ? error.description : ''
    const type = typeof error.type === 'string' ? error.type : 'error'
    throw new JmapError(description || type || fallback, { type, detail: description })
  }
  throw new JmapError(fallback)
}

export function useCalendarService() {
  const calendars: Ref<CalendarCollection[]> = ref([])
  const events: Ref<CalendarEvent[]> = ref([])
  const error: Ref<string | null> = ref(null)
  const inFlight = ref(0)
  const loading = computed(() => inFlight.value > 0)

  function beginOperation(): void {
    if (inFlight.value === 0) error.value = null
    inFlight.value++
  }

  function endOperation(): void {
    if (inFlight.value > 0) inFlight.value--
  }

  async function fetchCalendars(options: { autoCreate?: boolean } = {}): Promise<CalendarCollection[]> {
    beginOperation()
    try {
      const accountId = await jmapAccountId()
      const response = await jmapCall('Calendar/get', {
        accountId,
        properties: [
          'id',
          'name',
          'description',
          'color',
          'sortOrder',
          'isSubscribed',
          'isVisible',
          'isDefault',
          'myRights'
        ]
      })
      const list = Array.isArray(response.list)
        ? response.list.filter((entry): entry is JmapObject => !!entry && typeof entry === 'object')
        : []
      const cals: CalendarCollection[] = list.map((entry) => ({
        url: String(entry.id || ''),
        displayName: typeof entry.name === 'string' && entry.name ? entry.name : 'Calendar',
        color: normalizeDavColor(typeof entry.color === 'string' ? entry.color : null),
        description: typeof entry.description === 'string' ? entry.description : '',
        ctag: String(response.state ?? '')
      }))
      if (cals.length === 0 && options.autoCreate !== false) {
        const created = await createJmapCollection('calendar', 'Calendar', DEFAULT_CALENDAR_COLOR)
        cals.push({
          url: created,
          displayName: 'Calendar',
          color: DEFAULT_CALENDAR_COLOR,
          description: '',
          ctag: ''
        })
      }
      cals.sort((a, b) => {
        const aDefault =
          /default|personal|calendar/i.test(a.displayName) &&
          !/birthday|geburtstag/i.test(a.displayName)
            ? 0
            : 1
        const bDefault =
          /default|personal|calendar/i.test(b.displayName) &&
          !/birthday|geburtstag/i.test(b.displayName)
            ? 0
            : 1
        return aDefault - bDefault
      })
      calendars.value = cals
      return cals
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] fetchCalendars error:', err)
      return []
    } finally {
      endOperation()
    }
  }

  async function queryEventIds(filter: Record<string, unknown>, range?: TimeRange): Promise<string[]> {
    if (!range) return jmapQueryIds('CalendarEvent/query', { filter })
    const chunkMs = 180 * 24 * 60 * 60 * 1000
    const ids: string[] = []
    const seen = new Set<string>()
    for (let cursor = range.start.getTime(); cursor < range.end.getTime(); cursor += chunkMs) {
      const chunkEnd = Math.min(cursor + chunkMs, range.end.getTime())
      const chunkFilter = {
        ...filter,
        after: new Date(cursor).toISOString(),
        before: new Date(chunkEnd).toISOString()
      }
      const chunkIds = await jmapQueryIds('CalendarEvent/query', {
        filter: chunkFilter,
        expandRecurrences: true,
        timeZone: getLocalTimeZone()
      })
      for (const id of chunkIds) {
        if (seen.has(id)) continue
        seen.add(id)
        ids.push(id)
      }
    }
    return ids
  }

  async function fetchEvents(calendarId: string, range?: TimeRange): Promise<CalendarEvent[]> {
    beginOperation()
    try {
      const filter: Record<string, unknown> = { inCalendar: calendarId }
      const ids = await queryEventIds(filter, range)
      const objects = await jmapGetObjects('CalendarEvent/get', ids, CALENDAR_EVENT_PROPERTIES)
      const parsed: CalendarEvent[] = []
      for (const obj of objects) {
        if (obj['@type'] === 'Task') continue
        const calendarIds = obj.calendarIds
        if (!calendarIds || typeof calendarIds !== 'object' || Object.keys(calendarIds as object).length === 0) continue
        const evt = jscalendarToEvent(obj, calendarId)
        if (evt.start) parsed.push(evt)
      }
      events.value = parsed
      return parsed
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return []
    } finally {
      endOperation()
    }
  }

  async function fetchMasterEvent(event: CalendarEvent): Promise<CalendarEvent> {
    const baseId = event.baseJmapId
    if (!event.recurrenceId || !baseId) return event
    try {
      const accountId = await jmapAccountId()
      const response = await jmapCall('CalendarEvent/get', {
        accountId,
        ids: [baseId],
        properties: CALENDAR_EVENT_PROPERTIES
      })
      const obj = Array.isArray(response.list)
        ? (response.list.find((entry): entry is JmapObject => !!entry && typeof entry === 'object') ?? null)
        : null
      if (!obj) return event
      const master = jscalendarToEvent(obj, event.calendarId)
      master.jmapId = baseId
      master.href = baseId
      return master
    } catch (err) {
      console.warn('[planner] fetchMasterEvent failed:', err)
      return event
    }
  }

  async function fetchRawIcs(calendarId: string): Promise<string[]> {
    beginOperation()
    try {
      const evts = await fetchEvents(calendarId)
      const raws: string[] = []
      for (const event of evts) {
        if (event.rawIcs) {
          raws.push(event.rawIcs)
          continue
        }
        raws.push(
          await buildIcs({
            id: event.id,
            title: event.title,
            start: event.start,
            end: event.end,
            description: event.description,
            location: event.location,
            rrule: event.rrule,
            reminder: event.reminder,
            reminders: event.reminders
          })
        )
      }
      return raws
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return []
    } finally {
      endOperation()
    }
  }

  async function createEvent(
    calendarId: string,
    event: {
      id: string
      title: string
      start: string
      end: string
      description?: string
      location?: string
      rrule?: string
      reminder?: number
      reminders?: number[]
    }
  ): Promise<CalendarEvent | null> {
    try {
      const accountId = await jmapAccountId()
      const model: CalendarEvent = {
        ...event,
        calendarId,
        isAllDay: !event.start.includes(' ')
      }
      const object = eventToJscalCreate(model)
      object.calendarIds = { [calendarId]: true }
      const response = await jmapCall('CalendarEvent/set', {
        accountId,
        create: { c: object }
      })
      const created = response.created as Record<string, Record<string, unknown>> | undefined
      if (!created?.c?.id) throwSetError(response, 'c', 'Create event failed')
      const jmapId = String(created.c.id)
      const stored = jscalendarToEvent({ ...object, id: jmapId }, calendarId)
      stored.id = event.id
      stored.jmapId = jmapId
      stored.href = jmapId
      events.value.push(stored)
      return stored
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return null
    }
  }

  async function importEventIcs(
    calendarId: string,
    uid: string,
    ics: string
  ): Promise<'created' | 'exists' | 'failed'> {
    try {
      const accountId = await jmapAccountId()
      const normalized = ics.replace(/\r?\n/g, '\r\n')
      const payload = normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`
      const blobId = await jmapUpload(payload, 'text/calendar; charset=utf-8')
      const parseResponse = await jmapCall('CalendarEvent/parse', { accountId, blobIds: [blobId] })
      const parsedMap =
        parseResponse.parsed && typeof parseResponse.parsed === 'object'
          ? (parseResponse.parsed as Record<string, unknown>)
          : {}
      const list = Array.isArray(parsedMap[blobId]) ? (parsedMap[blobId] as JmapObject[]) : []
      const first = list.find((entry) => entry && entry['@type'] !== 'Task') ?? list[0]
      if (!first) return 'failed'
      const object = JSON.parse(JSON.stringify(first)) as JmapObject
      delete object.id
      delete object.baseEventId
      delete object.isDraft
      delete object.isOrigin
      if (!object.uid) object.uid = uid
      object.calendarIds = { [calendarId]: true }
      const response = await jmapCall('CalendarEvent/set', {
        accountId,
        create: { c: object }
      })
      const created = response.created as Record<string, Record<string, unknown>> | undefined
      if (created?.c?.id) return 'created'
      const notCreated = response.notCreated as Record<string, Record<string, unknown>> | undefined
      const fail = notCreated?.c
      if (fail && /duplicate|already|uid|exists/i.test(`${fail.type} ${fail.description}`)) return 'exists'
      if (fail) console.warn('[planner] Import event rejected:', uid, fail)
      return 'failed'
    } catch (err) {
      if (err instanceof JmapError && /duplicate|already exists|uid/i.test(`${err.message} ${err.detail || ''}`)) {
        return 'exists'
      }
      console.warn('[planner] Import event failed:', uid, err)
      return 'failed'
    }
  }

  function importEventsBulk(
    calendarId?: string,
    items?: string[]
  ): Promise<{ created: number; exists: number; failed: number } | null> {
    void calendarId
    void items
    return Promise.resolve(null)
  }

  async function updateEvent(event: CalendarEvent): Promise<boolean> {
    try {
      const targetId = event.jmapId || event.href
      if (!targetId) throw new Error('Event has no JMAP id')
      const accountId = await jmapAccountId()
      let currentAlerts: unknown = undefined
      try {
        const current = await jmapCall('CalendarEvent/get', {
          accountId,
          ids: [targetId],
          properties: ['id', 'alerts']
        })
        const first = Array.isArray(current.list)
          ? (current.list.find((entry): entry is JmapObject => !!entry && typeof entry === 'object') ?? null)
          : null
        currentAlerts = first?.alerts
      } catch {
        currentAlerts = undefined
      }
      const patch = eventToJscalPatch(event, {
        currentAlerts,
        includeRecurrence: !event.recurrenceId
      })
      const response = await jmapCall('CalendarEvent/set', {
        accountId,
        update: { [targetId]: patch }
      })
      const updated = response.updated as Record<string, unknown> | undefined
      if (!updated || !(targetId in updated)) {
        throwUpdateError(response, targetId, 'Update event failed')
      }
      const idx = events.value.findIndex((entry) => entry.id === event.id)
      if (idx !== -1) events.value[idx] = { ...event, jmapId: targetId, href: targetId }
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  async function deleteEvent(event: CalendarEvent): Promise<boolean> {
    try {
      const targetId = event.jmapId || event.href
      if (!targetId) throw new Error('Event has no JMAP id')
      const accountId = await jmapAccountId()
      const response = await jmapCall('CalendarEvent/set', {
        accountId,
        destroy: [targetId]
      })
      const destroyed = Array.isArray(response.destroyed) ? response.destroyed.map(String) : []
      if (!destroyed.includes(targetId)) {
        const notDestroyed = response.notDestroyed as Record<string, Record<string, unknown>> | undefined
        const fail = notDestroyed?.[targetId]
        if (fail && fail.type !== 'notFound') {
          throw new JmapError(String(fail.description || fail.type || 'Delete event failed'))
        }
      }
      events.value = events.value.filter((entry) => entry.id !== event.id)
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  function calendarState(): Promise<string> {
    return jmapGetState('CalendarEvent')
  }

  return {
    calendars,
    events,
    loading,
    error,
    fetchCalendars,
    fetchEvents,
    fetchMasterEvent,
    fetchRawIcs,
    createEvent,
    importEventIcs,
    importEventsBulk,
    updateEvent,
    deleteEvent,
    calendarState,
    userId: jmapUserId
  }
}

export async function createJmapCollection(
  type: 'calendar' | 'addressbook',
  displayName: string,
  color?: string
): Promise<string> {
  const accountId = await jmapAccountId()
  const object: Record<string, unknown> = { name: displayName }
  if (type === 'calendar' && color) object.color = normalizeDavColor(color)
  const method = type === 'calendar' ? 'Calendar/set' : 'AddressBook/set'
  const response = await jmapCall(method, { accountId, create: { c: object } })
  const created = response.created as Record<string, Record<string, unknown>> | undefined
  if (!created?.c?.id) throwSetError(response, 'c', `Create ${type} failed`)
  return String(created.c.id)
}

export async function createCollection(
  url: string,
  type: 'calendar' | 'addressbook',
  displayName: string
): Promise<void> {
  const id = await createJmapCollection(type, displayName)
  if (url) console.info(`[planner] Created ${type} collection: ${id}`)
}
