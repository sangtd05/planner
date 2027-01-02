import { ref } from 'vue'
import { davResourceName, ensureJmapReady, jmapUserId } from '../jmap/client'
import { createCalendar } from './useCollections'
import { useCalendarService } from './useCalendarService'
import { useContactsService } from '../composables/useContactsService'
import { useSettings } from '../settings/settingsStore'
import { birthdayReminderLeadMinutes } from '../settings/birthdayReminder'
import type { CalendarEvent, Contact } from '../types'

const LAST_KEY = 'cc-birthday-sync-last'
const DAY_MS = 24 * 60 * 60 * 1000

function syncStampKey(): string {
  return `${LAST_KEY}:${jmapUserId()}`
}

export interface ReconcileResult {
  created: number
  updated: number
  removed: number
}

export function isBirthdaySyncEnabled(): boolean {
  return useSettings().settings.value.birthdays.enabled
}

export function setBirthdaySyncEnabled(value: boolean): void {
  useSettings().update('birthdays.enabled', value)
}

function lastSyncedAt(): number {
  try {
    return Number(localStorage.getItem(syncStampKey()) || 0)
  } catch {
    return 0
  }
}

function markSynced(): void {
  try {
    localStorage.setItem(syncStampKey(), String(Date.now()))
  } catch {
    /* ignore */
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function birthdayTitle(c: Contact): string {
  return `🎂 ${c.displayName}`
}

async function birthdayUid(contactId: string): Promise<string> {
  return `bday-${await davResourceName(contactId)}`
}

function birthdayDates(bday: string): { start: string; end: string; mmdd: string } | null {
  const m = bday.match(/(\d{2})-(\d{2})$/)
  if (!m) return null
  const [, month, day] = m
  const year = new Date().getFullYear()
  const start = `${year}-${month}-${day}`
  const endDate = new Date(year, Number(month) - 1, Number(day) + 1)
  const end = `${endDate.getFullYear()}-${pad(endDate.getMonth() + 1)}-${pad(endDate.getDate())}`
  return { start, end, mmdd: `${month}-${day}` }
}

interface ExistingBday {
  event: CalendarEvent
  title: string
  mmdd: string
  reminders: number[]
}

export function useBirthdaySync() {
  const { fetchAddressBooks, fetchContacts, error: contactsError } = useContactsService()
  const calService = useCalendarService()
  const syncing = ref(false)

  function birthdayReminderLead(): number | null {
    return birthdayReminderLeadMinutes(useSettings().settings.value.birthdays.reminder)
  }

  async function resolveCalendar(
    calendarName: string,
    hasDesired: boolean
  ): Promise<string | null> {
    const calendars = await calService.fetchCalendars({ autoCreate: false })
    const settings = useSettings()
    const configured = settings.settings.value.birthdays.calendar
    if (configured) {
      const found = calendars.find((cal) => cal.url === configured)
      if (found) return found.url
    }
    const byName = calendars.find((cal) => /birthday/i.test(cal.displayName))
    if (byName) {
      settings.update('birthdays.calendar', byName.url)
      return byName.url
    }
    if (!hasDesired) return null
    const created = await createCalendar(calendarName)
    settings.update('birthdays.calendar', created)
    return created
  }

  async function fetchExistingBirthdays(calendarId: string): Promise<Map<string, ExistingBday>> {
    const map = new Map<string, ExistingBday>()
    const events = await calService.fetchEvents(calendarId)
    for (const evt of events) {
      if (!evt.id.startsWith('bday-')) continue
      map.set(evt.id, {
        event: evt,
        title: evt.title,
        mmdd: evt.start.slice(5, 10),
        reminders: [...(evt.reminders ?? [])].sort((a, b) => a - b)
      })
    }
    return map
  }

  async function reconcile(opts: { calendarName?: string } = {}): Promise<ReconcileResult | null> {
    if (syncing.value) return null
    if (!(await ensureJmapReady())) return null

    syncing.value = true
    try {
      const books = await fetchAddressBooks()
      const contacts: Contact[] = []
      let anyBookFailed = false
      for (const book of books) {
        try {
          contacts.push(...(await fetchContacts(book.url)))
          if (contactsError.value) anyBookFailed = true
        } catch (err) {
          anyBookFailed = true
          console.warn('[planner] birthday sync: book fetch failed:', book.url, err)
        }
      }
      const withBday = contacts.filter((c) => c.birthday)
      const reminderLead = birthdayReminderLead()
      const desiredReminders = reminderLead === null ? [] : [reminderLead]
      const desired = new Map<
        string,
        { title: string; start: string; end: string; mmdd: string; reminders: number[] }
      >()
      for (const c of withBday) {
        const dates = birthdayDates(c.birthday!)
        if (!dates) continue
        desired.set(await birthdayUid(c.id), {
          title: birthdayTitle(c),
          ...dates,
          reminders: desiredReminders
        })
      }

      const calendarId = await resolveCalendar(opts.calendarName || 'Birthdays', desired.size > 0)
      if (!calendarId) {
        markSynced()
        return { created: 0, updated: 0, removed: 0 }
      }

      const existing = await fetchExistingBirthdays(calendarId)
      let created = 0
      let updated = 0
      let removed = 0
      const sameReminders = (a: number[], b: number[]): boolean =>
        a.length === b.length && a.every((minutes, index) => minutes === b[index])

      for (const [uid, d] of desired) {
        const ex = existing.get(uid)
        if (
          ex &&
          ex.title === d.title &&
          ex.mmdd === d.mmdd &&
          sameReminders(ex.reminders, d.reminders)
        ) {
          continue
        }
        if (!ex) {
          const result = await calService.createEvent(calendarId, {
            id: uid,
            title: d.title,
            start: d.start,
            end: d.end,
            rrule: 'FREQ=YEARLY',
            reminders: d.reminders
          })
          if (result) created++
        } else {
          const ok = await calService.updateEvent({
            ...ex.event,
            title: d.title,
            start: d.start,
            end: d.end,
            isAllDay: true,
            rrule: 'FREQ=YEARLY',
            reminders: d.reminders
          })
          if (ok) updated++
        }
      }

      const safeToPrune = (desired.size > 0 || existing.size === 0) && !anyBookFailed
      if (safeToPrune) {
        for (const [uid, ex] of existing) {
          if (desired.has(uid)) continue
          const ok = await calService.deleteEvent(ex.event)
          if (ok) removed++
        }
      }

      markSynced()
      return { created, updated, removed }
    } finally {
      syncing.value = false
    }
  }

  async function maybeAutoSync(
    opts: { calendarName?: string } = {}
  ): Promise<ReconcileResult | null> {
    if (!isBirthdaySyncEnabled()) return null
    if (Date.now() - lastSyncedAt() < DAY_MS) return null
    try {
      return await reconcile(opts)
    } catch (err) {
      console.warn('[planner] birthday auto-sync failed:', err)
      return null
    }
  }

  return { syncing, reconcile, maybeAutoSync }
}
