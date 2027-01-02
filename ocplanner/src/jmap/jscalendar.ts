import { formatDateTime, getLocalTimeZone, zonedWallClockToDate } from '../ics/datetime'
import type { CalendarEvent, EventAttendee, EventOrganizer, Task, TaskStatus } from '../types'

export type JmapValue = unknown
export type JmapObject = Record<string, unknown>

export const CALENDAR_EVENT_PROPERTIES = [
  '@type',
  'id',
  'baseEventId',
  'uid',
  'calendarIds',
  'title',
  'description',
  'start',
  'duration',
  'timeZone',
  'showWithoutTime',
  'due',
  'locations',
  'mainLocationId',
  'alerts',
  'recurrenceRule',
  'recurrenceId',
  'recurrenceOverrides',
  'participants',
  'organizerCalendarAddress',
  'status',
  'progress',
  'progressUpdated',
  'priority',
  'keywords',
  'updated'
]

const DURATION_RE = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i

export function parseDurationSeconds(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = DURATION_RE.exec(value.trim())
  if (!match) return null
  const sign = match[1] === '-' ? -1 : 1
  const weeks = Number(match[2] || 0)
  const days = Number(match[3] || 0)
  const hours = Number(match[4] || 0)
  const minutes = Number(match[5] || 0)
  const seconds = Number(match[6] || 0)
  return sign * (weeks * 604800 + days * 86400 + hours * 3600 + minutes * 60 + seconds)
}

export function formatIsoDuration(seconds: number, allDay = false): string {
  const total = Math.max(0, Math.round(Math.abs(seconds)))
  if (allDay) {
    const days = Math.max(1, Math.round(total / 86400))
    return `P${days}D`
  }
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  let out = 'P'
  if (days > 0) out += `${days}D`
  if (hours > 0 || minutes > 0 || secs > 0 || days === 0) {
    out += 'T'
    if (hours > 0) out += `${hours}H`
    if (minutes > 0) out += `${minutes}M`
    if (secs > 0 || (hours === 0 && minutes === 0)) out += `${secs}S`
  }
  return out
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

function diffDays(start: string, end: string): number {
  const [y1, m1, d1] = start.slice(0, 10).split('-').map(Number)
  const [y2, m2, d2] = end.slice(0, 10).split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000)
}

function parseLocalDigits(value: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value.trim())
  if (!match) return null
  return {
    y: Number(match[1]),
    mo: Number(match[2]),
    d: Number(match[3]),
    h: Number(match[4] || 0),
    mi: Number(match[5] || 0),
    s: Number(match[6] || 0)
  }
}

const OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i

function jscalDateTimeToDate(value: string, timeZone: string | null | undefined): Date | null {
  const raw = value.trim()
  if (OFFSET_RE.test(raw)) {
    const d = new Date(raw)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const p = parseLocalDigits(raw)
  if (!p) return null
  if (timeZone) {
    const resolved = zonedWallClockToDate(p.y, p.mo, p.d, p.h, p.mi, timeZone)
    if (resolved) return resolved
  }
  return new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s)
}

function jscalValueToModel(value: unknown, timeZone: unknown, showWithoutTime: boolean): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  if (showWithoutTime) return value.trim().slice(0, 10)
  const date = jscalDateTimeToDate(value, typeof timeZone === 'string' ? timeZone : null)
  if (!date) return undefined
  return formatDateTime(date)
}

function modelToJscalDateTime(value: string, allDay: boolean): string {
  if (allDay) return `${value.slice(0, 10)}T00:00:00`
  const p = parseLocalDigits(value)
  if (!p) return `${value.slice(0, 10)}T00:00:00`
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`
}

function durationFromModel(start: string, end: string, allDay: boolean): { duration: string; seconds: number } {
  if (allDay) {
    const days = Math.max(1, diffDays(start, end))
    return { duration: `P${days}D`, seconds: days * 86400 }
  }
  const s = parseLocalDigits(start)
  const e = parseLocalDigits(end)
  if (!s || !e) return { duration: 'PT0S', seconds: 0 }
  const sDate = new Date(s.y, s.mo - 1, s.d, s.h, s.mi, s.s)
  const eDate = new Date(e.y, e.mo - 1, e.d, e.h, e.mi, e.s)
  const seconds = Math.max(0, Math.round((eDate.getTime() - sDate.getTime()) / 1000))
  return { duration: formatIsoDuration(seconds), seconds }
}

function formatSignedDuration(seconds: number): string {
  if (seconds === 0) return 'PT0S'
  const sign = seconds < 0 ? '-' : ''
  const total = Math.abs(Math.round(seconds))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  let out = `${sign}P`
  if (days > 0) out += `${days}D`
  if (hours > 0 || minutes > 0 || secs > 0 || days === 0) {
    out += 'T'
    if (hours > 0) out += `${hours}H`
    if (minutes > 0) out += `${minutes}M`
    if (secs > 0 || (hours === 0 && minutes === 0)) out += `${secs}S`
  }
  return out
}

export function alertsToReminders(alerts: unknown, durationSeconds = 0): number[] | undefined {
  if (!alerts || typeof alerts !== 'object') return undefined
  const reminders: number[] = []
  for (const alert of Object.values(alerts as Record<string, unknown>)) {
    if (!alert || typeof alert !== 'object') continue
    const obj = alert as JmapObject
    const action = typeof obj.action === 'string' ? obj.action.toLowerCase() : 'display'
    if (action !== 'display') continue
    const trigger = obj.trigger as JmapObject | undefined
    if (!trigger || typeof trigger !== 'object') continue
    if (typeof trigger.offset !== 'string') continue
    const offset = parseDurationSeconds(trigger.offset)
    if (offset === null) continue
    const relativeTo = typeof trigger.relativeTo === 'string' ? trigger.relativeTo : 'start'
    const relativeOffset = relativeTo === 'end' ? offset + durationSeconds : offset
    const minutes = Math.round(-relativeOffset / 60)
    if (!reminders.includes(minutes)) reminders.push(minutes)
  }
  return reminders.length > 0 ? reminders : undefined
}

export function mergeAlerts(current: unknown, reminders: number[]): Record<string, JmapObject> | null {
  const kept: Record<string, JmapObject> = {}
  const currentMap =
    current && typeof current === 'object' ? (current as Record<string, JmapObject>) : {}
  const desired = reminders.map((minutes) => {
    const offset = formatSignedDuration(-minutes * 60)
    return { offset }
  })
  const usedKeys = new Set<string>()
  for (const [key, alert] of Object.entries(currentMap)) {
    if (!alert || typeof alert !== 'object') continue
    const action = typeof alert.action === 'string' ? alert.action.toLowerCase() : 'display'
    if (action !== 'display') {
      kept[key] = alert
      continue
    }
    const trigger = alert.trigger as JmapObject | undefined
    const offset = trigger && typeof trigger.offset === 'string' ? trigger.offset : null
    const relativeTo =
      trigger && typeof trigger.relativeTo === 'string' ? trigger.relativeTo : 'start'
    if (relativeTo !== 'start' || offset === null) continue
    const target = desired.find((d) => d.offset === offset && !usedKeys.has(d.offset))
    if (target) {
      kept[key] = alert
      usedKeys.add(offset)
    }
  }
  let counter = 1
  for (const entry of desired) {
    if (usedKeys.has(entry.offset)) continue
    let key = `a${counter++}`
    while (kept[key]) key = `a${counter++}`
    kept[key] = {
      '@type': 'Alert',
      action: 'display',
      trigger: {
        '@type': 'OffsetTrigger',
        offset: entry.offset,
        relativeTo: 'start'
      }
    }
  }
  return Object.keys(kept).length > 0 ? kept : null
}

function alertsFromReminders(reminders: number[] | undefined): Record<string, JmapObject> | undefined {
  if (!reminders || reminders.length === 0) return undefined
  return mergeAlerts(null, reminders) ?? undefined
}

function rruleRuleObject(raw: unknown): JmapObject | null {
  if (Array.isArray(raw)) {
    const first = raw.find((entry) => entry && typeof entry === 'object')
    return first ? (first as JmapObject) : null
  }
  return raw && typeof raw === 'object' ? (raw as JmapObject) : null
}

export function jscalRruleToString(raw: unknown): string | undefined {
  const rule = rruleRuleObject(raw)
  if (!rule) return undefined
  const parts: string[] = []
  if (typeof rule.frequency === 'string') parts.push(`FREQ=${rule.frequency.toUpperCase()}`)
  if (typeof rule.interval === 'number' && rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`)
  if (Array.isArray(rule.byDay)) {
    const days = rule.byDay
      .map((entry) => {
        if (typeof entry === 'string') return entry.toUpperCase()
        if (!entry || typeof entry !== 'object') return ''
        const day = String((entry as JmapObject).day || '').toUpperCase()
        const nth = (entry as JmapObject).nthOfPeriod
        return typeof nth === 'number' && nth !== 0 ? `${nth}${day}` : day
      })
      .filter(Boolean)
    if (days.length > 0) parts.push(`BYDAY=${days.join(',')}`)
  }
  const arrays: Array<[string, unknown]> = [
    ['BYMONTHDAY', rule.byMonthDay],
    ['BYMONTH', rule.byMonth],
    ['BYYEARDAY', rule.byYearDay],
    ['BYWEEKNO', rule.byWeekNo],
    ['BYHOUR', rule.byHour],
    ['BYMINUTE', rule.byMinute],
    ['BYSECOND', rule.bySecond],
    ['BYSETPOS', rule.bySetPosition]
  ]
  for (const [name, value] of arrays) {
    if (Array.isArray(value) && value.length > 0) {
      parts.push(`${name}=${value.map((entry) => String(entry)).join(',')}`)
    }
  }
  if (typeof rule.count === 'number') parts.push(`COUNT=${rule.count}`)
  if (typeof rule.until === 'string' && rule.until) {
    const until = rule.until
      .replace(/[-:]/g, '')
      .replace(/\.\d+/, '')
      .replace(/^(\d{8}T\d{6})Z?$/, '$1')
    parts.push(`UNTIL=${rule.until.endsWith('Z') ? `${until}Z` : until}`)
  }
  return parts.length > 0 ? parts.join(';') : undefined
}

export function rruleStringToJscal(rrule: string | undefined): JmapObject | undefined {
  if (!rrule || !rrule.trim()) return undefined
  const parts = new Map<string, string>()
  for (const segment of rrule.split(';')) {
    const idx = segment.indexOf('=')
    if (idx === -1) continue
    parts.set(segment.slice(0, idx).toUpperCase(), segment.slice(idx + 1))
  }
  const freq = parts.get('FREQ')
  if (!freq) return undefined
  const rule: JmapObject = {
    frequency: freq.toLowerCase(),
    interval: Number(parts.get('INTERVAL') || 1) || 1
  }
  const byDay = parts.get('BYDAY')
  if (byDay) {
    rule.byDay = byDay
      .split(',')
      .map((entry) => {
        const match = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(entry.trim())
        if (!match) return null
        const day = match[2].toLowerCase()
        return match[1] ? { day, nthOfPeriod: Number(match[1]) } : { day }
      })
      .filter(Boolean)
  }
  const byMonthDay = parts.get('BYMONTHDAY')
  if (byMonthDay) rule.byMonthDay = byMonthDay.split(',').map(Number).filter((n) => Number.isFinite(n))
  const byMonth = parts.get('BYMONTH')
  if (byMonth) rule.byMonth = byMonth.split(',').map((entry) => entry.trim())
  const byYearDay = parts.get('BYYEARDAY')
  if (byYearDay) rule.byYearDay = byYearDay.split(',').map(Number).filter((n) => Number.isFinite(n))
  const byWeekNo = parts.get('BYWEEKNO')
  if (byWeekNo) rule.byWeekNo = byWeekNo.split(',').map(Number).filter((n) => Number.isFinite(n))
  const byHour = parts.get('BYHOUR')
  if (byHour) rule.byHour = byHour.split(',').map(Number).filter((n) => Number.isFinite(n))
  const byMinute = parts.get('BYMINUTE')
  if (byMinute) rule.byMinute = byMinute.split(',').map(Number).filter((n) => Number.isFinite(n))
  const bySecond = parts.get('BYSECOND')
  if (bySecond) rule.bySecond = bySecond.split(',').map(Number).filter((n) => Number.isFinite(n))
  const bySetPosition = parts.get('BYSETPOS')
  if (bySetPosition) rule.bySetPosition = bySetPosition.split(',').map(Number).filter((n) => Number.isFinite(n))
  const count = parts.get('COUNT')
  if (count && Number(count) > 0) rule.count = Number(count)
  const until = parts.get('UNTIL')
  if (until) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?Z?$/.exec(until)
    if (match) {
      const base = `${match[1]}-${match[2]}-${match[3]}T${match[4] || '00'}:${match[5] || '00'}:${match[6] || '00'}`
      rule.until = until.endsWith('Z') ? `${base}Z` : base
    }
  }
  return rule
}

function participantRole(participant: JmapObject): 'owner' | 'chair' | 'required' | 'optional' | 'informational' | string {
  const roles =
    participant.roles && typeof participant.roles === 'object'
      ? (participant.roles as Record<string, unknown>)
      : {}
  if (roles.owner || participant.isOwner) return 'owner'
  if (roles.chair) return 'chair'
  if (roles.optional) return 'optional'
  if (roles.informational) return 'informational'
  if (roles.required || roles.attendee) return 'required'
  if (typeof participant.role === 'string') return participant.role.toLowerCase()
  return 'required'
}

function partstatFromJscal(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.replace(/-/g, '-').toUpperCase()
}

function eventPeople(obj: JmapObject): { organizer?: EventOrganizer; attendees?: EventAttendee[] } {
  const participants =
    obj.participants && typeof obj.participants === 'object'
      ? (obj.participants as Record<string, JmapObject>)
      : {}
  let organizer: EventOrganizer | undefined
  const attendees: EventAttendee[] = []
  const ownerAddress =
    typeof obj.organizerCalendarAddress === 'string'
      ? obj.organizerCalendarAddress.replace(/^mailto:/i, '').trim()
      : ''
  for (const participant of Object.values(participants)) {
    if (!participant || typeof participant !== 'object') continue
    const rawEmail =
      typeof participant.email === 'string'
        ? participant.email
        : typeof participant.calendarAddress === 'string'
          ? participant.calendarAddress.replace(/^mailto:/i, '')
          : ''
    const email = rawEmail.trim()
    if (!email) continue
    const name = typeof participant.name === 'string' && participant.name.trim() ? participant.name.trim() : undefined
    const role = participantRole(participant)
    if (role === 'owner' || (ownerAddress && email.toLowerCase() === ownerAddress.toLowerCase() && !organizer)) {
      organizer = { email, ...(name ? { name } : {}) }
      continue
    }
    const roleMap: Record<string, string> = {
      chair: 'CHAIR',
      required: 'REQ-PARTICIPANT',
      optional: 'OPT-PARTICIPANT',
      informational: 'NON-PARTICIPANT'
    }
    const partstat = partstatFromJscal(participant.participationStatus)
    attendees.push({
      email,
      ...(name ? { name } : {}),
      ...(partstat ? { partstat } : {}),
      ...(roleMap[role] ? { role: roleMap[role] } : {})
    })
  }
  if (!organizer && ownerAddress) {
    const match = attendees.find((a) => a.email.toLowerCase() === ownerAddress.toLowerCase())
    organizer = match ? { email: match.email, ...(match.name ? { name: match.name } : {}) } : { email: ownerAddress }
  }
  return { organizer, attendees: attendees.length > 0 ? attendees : undefined }
}

function locationFromJscal(obj: JmapObject): string | undefined {
  const locations =
    obj.locations && typeof obj.locations === 'object'
      ? (obj.locations as Record<string, JmapObject>)
      : {}
  const mainId = typeof obj.mainLocationId === 'string' ? obj.mainLocationId : ''
  const preferred = mainId && locations[mainId] ? locations[mainId] : Object.values(locations)[0]
  if (!preferred || typeof preferred !== 'object') return undefined
  if (typeof preferred.name === 'string' && preferred.name.trim()) return preferred.name
  if (typeof preferred.description === 'string' && preferred.description.trim()) return preferred.description
  return undefined
}

export function jscalendarToEvent(obj: JmapObject, fallbackCalendarId = ''): CalendarEvent {
  const calendarIds =
    obj.calendarIds && typeof obj.calendarIds === 'object'
      ? (obj.calendarIds as Record<string, unknown>)
      : {}
  const calendarId = Object.keys(calendarIds).find((key) => calendarIds[key] === true) || fallbackCalendarId
  const uid = typeof obj.uid === 'string' && obj.uid ? obj.uid : String(obj.id || '')
  const recurrenceId = typeof obj.recurrenceId === 'string' ? obj.recurrenceId : undefined
  const jmapId = String(obj.id || '')
  const allDay = obj.showWithoutTime === true
  const durationSeconds = parseDurationSeconds(obj.duration) ?? 0
  let start = ''
  let end = ''
  if (allDay) {
    const startDate = typeof obj.start === 'string' ? obj.start.slice(0, 10) : ''
    start = startDate
    const days = Math.max(0, Math.round(durationSeconds / 86400))
    end = startDate ? addDays(startDate, days) : ''
  } else {
    const timeZone = typeof obj.timeZone === 'string' ? obj.timeZone : null
    const startDate =
      typeof obj.start === 'string' ? jscalDateTimeToDate(obj.start, timeZone) : null
    if (startDate) {
      start = formatDateTime(startDate)
      end = formatDateTime(new Date(startDate.getTime() + durationSeconds * 1000))
    }
  }
  const reminders = alertsToReminders(obj.alerts, durationSeconds)
  const rrule = recurrenceId ? undefined : jscalRruleToString(obj.recurrenceRule)
  const { organizer, attendees } = eventPeople(obj)
  const internalId = recurrenceId ? `${uid}_${recurrenceId}` : uid
  return {
    id: internalId,
    title: typeof obj.title === 'string' && obj.title ? obj.title : '(untitled)',
    start,
    end,
    description: typeof obj.description === 'string' && obj.description ? obj.description : undefined,
    location: locationFromJscal(obj),
    calendarId,
    href: jmapId,
    jmapId,
    baseJmapId: typeof obj.baseEventId === 'string' ? obj.baseEventId : undefined,
    isAllDay: allDay,
    rrule,
    reminder: reminders?.[0],
    reminders,
    organizer,
    attendees,
    recurringEventId: recurrenceId ? uid : undefined,
    recurrenceId
  }
}

export function eventToJscalCreate(event: CalendarEvent): JmapObject {
  const allDay = event.isAllDay ?? !event.start.includes(' ')
  const { duration } = durationFromModel(event.start, event.end, allDay)
  const timeZone = getLocalTimeZone()
  const obj: JmapObject = {
    '@type': 'Event',
    uid: event.id,
    title: event.title,
    calendarIds: { [event.calendarId]: true },
    start: modelToJscalDateTime(event.start, allDay),
    duration,
    showWithoutTime: allDay
  }
  if (!allDay) obj.timeZone = timeZone
  if (event.description) obj.description = event.description
  if (event.location) obj.locations = { loc1: { '@type': 'Location', name: event.location } }
  const recurrenceRule = rruleStringToJscal(event.rrule)
  if (recurrenceRule) obj.recurrenceRule = recurrenceRule
  const reminders = event.reminders ?? (event.reminder !== undefined && event.reminder >= 0 ? [event.reminder] : undefined)
  const alerts = alertsFromReminders(reminders)
  if (alerts) obj.alerts = alerts
  return obj
}

export function eventToJscalPatch(
  event: CalendarEvent,
  opts: { currentAlerts?: unknown; includeRecurrence?: boolean } = {}
): JmapObject {
  const allDay = event.isAllDay ?? !event.start.includes(' ')
  const { duration } = durationFromModel(event.start, event.end, allDay)
  const timeZone = getLocalTimeZone()
  const patch: JmapObject = {
    title: event.title,
    start: modelToJscalDateTime(event.start, allDay),
    duration,
    showWithoutTime: allDay,
    timeZone: allDay ? null : timeZone,
    description: event.description || null,
    locations: event.location
      ? { loc1: { '@type': 'Location', name: event.location } }
      : null
  }
  const reminders = event.reminders ?? (event.reminder !== undefined && event.reminder >= 0 ? [event.reminder] : undefined)
  if (reminders !== undefined) {
    patch.alerts = mergeAlerts(opts.currentAlerts, reminders)
  }
  if (opts.includeRecurrence !== false) {
    patch.recurrenceRule = rruleStringToJscal(event.rrule) ?? null
  }
  return patch
}

const PROGRESS_TO_STATUS: Record<string, TaskStatus> = {
  'needs-action': 'NEEDS-ACTION',
  'in-process': 'IN-PROCESS',
  completed: 'COMPLETED',
  cancelled: 'CANCELLED'
}

const STATUS_TO_PROGRESS: Record<TaskStatus, string> = {
  'NEEDS-ACTION': 'needs-action',
  'IN-PROCESS': 'in-process',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled'
}

export function jscalendarToTask(obj: JmapObject, fallbackCalendarId = ''): Task {
  const calendarIds =
    obj.calendarIds && typeof obj.calendarIds === 'object'
      ? (obj.calendarIds as Record<string, unknown>)
      : {}
  const calendarId = Object.keys(calendarIds).find((key) => calendarIds[key] === true) || fallbackCalendarId
  const uid = typeof obj.uid === 'string' && obj.uid ? obj.uid : String(obj.id || '')
  const jmapId = String(obj.id || '')
  const showWithoutTime = obj.showWithoutTime === true
  const timeZone = typeof obj.timeZone === 'string' ? obj.timeZone : null
  const progress = typeof obj.progress === 'string' ? obj.progress : 'needs-action'
  const status = PROGRESS_TO_STATUS[progress] ?? 'NEEDS-ACTION'
  const keywords =
    obj.keywords && typeof obj.keywords === 'object'
      ? (obj.keywords as Record<string, unknown>)
      : {}
  const categories = Object.keys(keywords).filter((key) => keywords[key] === true)
  const reminders = alertsToReminders(obj.alerts)
  const completed =
    typeof obj.progressUpdated === 'string'
      ? jscalValueToModel(obj.progressUpdated, null, false)
      : undefined
  return {
    id: uid || jmapId,
    title: typeof obj.title === 'string' && obj.title ? obj.title : '(untitled)',
    description: typeof obj.description === 'string' && obj.description ? obj.description : undefined,
    due: jscalValueToModel(obj.due, timeZone, showWithoutTime),
    start: jscalValueToModel(obj.start, timeZone, showWithoutTime),
    priority: typeof obj.priority === 'number' ? obj.priority : 0,
    status,
    completed,
    percentComplete: status === 'COMPLETED' ? 100 : status === 'IN-PROCESS' ? 50 : 0,
    categories: categories.length > 0 ? categories : undefined,
    calendarId,
    href: jmapId,
    jmapId,
    reminders
  }
}

export function taskToJscalCreate(task: Omit<Task, 'calendarId'> & { calendarId: string }): JmapObject {
  const timeRef = task.due || task.start || ''
  const allDay = !!timeRef && !timeRef.includes(' ')
  const timeZone = getLocalTimeZone()
  const obj: JmapObject = {
    '@type': 'Task',
    uid: task.id,
    title: task.title,
    calendarIds: { [task.calendarId]: true },
    progress: STATUS_TO_PROGRESS[task.status] ?? 'needs-action',
    priority: Number(task.priority) || 0,
    showWithoutTime: allDay
  }
  if (!allDay) obj.timeZone = timeZone
  if (task.description) obj.description = task.description
  if (task.due) obj.due = modelToJscalDateTime(task.due, allDay)
  if (task.start) obj.start = modelToJscalDateTime(task.start, allDay)
  if (task.categories?.length) {
    obj.keywords = Object.fromEntries(task.categories.map((category) => [category, true]))
  }
  if (task.status === 'COMPLETED') {
    const stamp = task.completed ? modelToJscalDateTime(task.completed, false) : new Date().toISOString()
    obj.progressUpdated = task.completed
      ? new Date(stamp.includes('Z') ? stamp : `${stamp}Z`).toISOString()
      : stamp
  }
  const alerts = alertsFromReminders(task.reminders)
  if (alerts) obj.alerts = alerts
  return obj
}

export function taskToJscalPatch(task: Task, previous?: Task): JmapObject {
  const timeRef = task.due || task.start || ''
  const allDay = !!timeRef && !timeRef.includes(' ')
  const timeZone = getLocalTimeZone()
  const patch: JmapObject = {
    title: task.title,
    description: task.description || null,
    due: task.due ? modelToJscalDateTime(task.due, allDay) : null,
    priority: Number(task.priority) || 0,
    progress: STATUS_TO_PROGRESS[task.status] ?? 'needs-action',
    showWithoutTime: allDay,
    timeZone: allDay ? null : timeZone
  }
  if (task.start) patch.start = modelToJscalDateTime(task.start, allDay)
  if (!previous || previous.status !== task.status) {
    if (task.status === 'COMPLETED') {
      patch.progressUpdated = new Date().toISOString()
    } else {
      patch.progressUpdated = null
    }
  }
  if (previous && previous.calendarId !== task.calendarId) {
    patch.calendarIds = { [previous.calendarId]: null, [task.calendarId]: true }
  }
  return patch
}

export function isJscalTask(obj: JmapObject): boolean {
  return obj['@type'] === 'Task'
}

export function isJscalEvent(obj: JmapObject): boolean {
  return obj['@type'] === 'Event' || obj['@type'] === undefined
}
