// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => ({ accessToken: 'test-token' })
}))

import { resetDAVClient } from '../../src/composables/useDAVClient'
import { cacheWrite, setCacheStorageForTests } from '../../src/composables/offlineCache'
import {
  buildTaskQueryBody,
  buildTodoIcs,
  filterTasks,
  isTaskDone,
  sortTasks,
  parseVtodoToTask,
  patchTodoIcs,
  setTodoCompletedIcs,
  setTodoStatusIcs,
  supportsTasks,
  useTasksService
} from '../../src/composables/useTasksService'
import type { Task } from '../../src/types'

afterEach(() => {
  vi.unstubAllGlobals()
  resetDAVClient()
  setCacheStorageForTests(undefined)
})

// ── Fixtures authored the way other clients write them ──────────────────────

/** Thunderbird: X-MOZ-* bookkeeping, VALARM, zoned DUE/DTSTART, CATEGORIES. */
const THUNDERBIRD_ICS = [
  'BEGIN:VCALENDAR',
  'PRODID:-//Mozilla.org/NONSGML Mozilla Calendar V1.1//EN',
  'VERSION:2.0',
  'BEGIN:VTODO',
  'CREATED:20260301T080000Z',
  'LAST-MODIFIED:20260302T080000Z',
  'DTSTAMP:20260302T080000Z',
  'UID:thunderbird-task-1@example.org',
  'SUMMARY:Write quarterly report',
  'DESCRIPTION:Numbers for Q1',
  'DUE;TZID=Europe/Berlin:20260315T170000',
  'DTSTART;TZID=Europe/Berlin:20260310T090000',
  'PRIORITY:1',
  'STATUS:IN-PROCESS',
  'PERCENT-COMPLETE:40',
  'CATEGORIES:Work,Admin',
  'X-MOZ-GENERATION:3',
  'X-MOZ-LASTACK:20260301T090000Z',
  'X-MOZ-SNOOZE-TIME:20260316T070000Z',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT15M',
  'DESCRIPTION:Write quarterly report',
  'END:VALARM',
  'END:VTODO',
  'END:VCALENDAR'
].join('\r\n')

/** Apple Reminders: date-only DUE, X-APPLE-* props, no STATUS. */
const APPLE_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Apple Inc.//iOS 17.0//EN',
  'BEGIN:VTODO',
  'CREATED:20260110T090000Z',
  'DTSTAMP:20260110T090000Z',
  'LAST-MODIFIED:20260110T090000Z',
  'UID:apple-reminder-1',
  'SUMMARY:Buy milk',
  'DESCRIPTION:2 litres',
  'DUE;VALUE=DATE:20260112',
  'PRIORITY:5',
  'CATEGORIES:Errands',
  'X-APPLE-SORT-ORDER:731243118',
  'X-APPLE-DEFAULT-ALARM:TRUE',
  'END:VTODO',
  'END:VCALENDAR'
].join('\r\n')

/** Minimal VTODO as the app itself writes it. */
const MINIMAL_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//OpenCloud//Planner//EN',
  'BEGIN:VTODO',
  'UID:minimal-1',
  'DTSTAMP:20260401T080000Z',
  'SUMMARY:Minimal task',
  'END:VTODO',
  'END:VCALENDAR'
].join('\r\n')

/** Recurring master: no expansion, the master is shown as-is. */
const RECURRING_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Test//EN',
  'BEGIN:VTODO',
  'UID:recurring-1',
  'DTSTAMP:20260401T080000Z',
  'SUMMARY:Water plants',
  'DUE;VALUE=DATE:20260401',
  'RRULE:FREQ=WEEKLY',
  'END:VTODO',
  'END:VCALENDAR'
].join('\r\n')

function icsLines(ics: string): string[] {
  return ics.split(/\r\n|\n/)
}

function findLine(ics: string, prefix: string): string | undefined {
  return icsLines(ics).find((line) => line.startsWith(prefix))
}

const baseTask = {
  id: 'task-1',
  title: 'Write quarterly report',
  priority: 0,
  status: 'NEEDS-ACTION' as const,
  percentComplete: 0,
  calendarId: 'http://localhost:3000/dav/cal/user-1/tasks/'
}

describe('parseVtodoToTask', () => {
  it('reads a Thunderbird VTODO including X-MOZ props, priority and categories', async () => {
    const task = await parseVtodoToTask(
      THUNDERBIRD_ICS,
      'cal-tasks',
      'http://dav.test/cal/tb.ics',
      '"etag-tb"'
    )

    expect(task).not.toBeNull()
    expect(task!.id).toBe('thunderbird-task-1@example.org')
    expect(task!.title).toBe('Write quarterly report')
    expect(task!.description).toBe('Numbers for Q1')
    expect(task!.priority).toBe(1)
    expect(task!.status).toBe('IN-PROCESS')
    expect(task!.percentComplete).toBe(40)
    expect(task!.categories).toEqual(['Work', 'Admin'])
    expect(task!.completed).toBeUndefined()
    expect(task!.calendarId).toBe('cal-tasks')
    expect(task!.href).toBe('http://dav.test/cal/tb.ics')
    expect(task!.etag).toBe('"etag-tb"')
    // Round-trip fidelity: the untouched original is kept for patching.
    expect(task!.rawIcs).toBe(THUNDERBIRD_ICS)
  })

  it('resolves a zoned DUE to the same instant as its UTC equivalent', async () => {
    const zoned = await parseVtodoToTask(THUNDERBIRD_ICS, 'cal-tasks')
    const utcEquivalent = await parseVtodoToTask(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:x',
        'BEGIN:VTODO',
        'UID:thunderbird-task-1@example.org',
        'DUE:20260315T160000Z',
        'DTSTART:20260310T080000Z',
        'SUMMARY:Write quarterly report',
        'END:VTODO',
        'END:VCALENDAR'
      ].join('\r\n'),
      'cal-tasks'
    )

    // 17:00 Europe/Berlin in March (CET, UTC+1) == 16:00 UTC.
    expect(zoned!.due).toBe(utcEquivalent!.due)
    expect(zoned!.start).toBe(utcEquivalent!.start)
  })

  it('reads an Apple Reminders VTODO with a date-only DUE', async () => {
    const task = await parseVtodoToTask(APPLE_ICS, 'cal-reminders')

    expect(task!.due).toBe('2026-01-12')
    expect(task!.due!.includes(' ')).toBe(false)
    expect(task!.start).toBeUndefined()
    expect(task!.priority).toBe(5)
    expect(task!.percentComplete).toBe(0)
    // No STATUS and no COMPLETED stamp in the source.
    expect(task!.status).toBe('NEEDS-ACTION')
    expect(task!.categories).toEqual(['Errands'])
    expect(task!.completed).toBeUndefined()
  })

  it('applies RFC defaults to a minimal VTODO', async () => {
    const task = await parseVtodoToTask(MINIMAL_ICS, 'cal-tasks')

    expect(task).toMatchObject({
      id: 'minimal-1',
      title: 'Minimal task',
      priority: 0,
      status: 'NEEDS-ACTION',
      percentComplete: 0
    })
    expect(task!.due).toBeUndefined()
    expect(task!.description).toBeUndefined()
  })

  it('derives COMPLETED from a COMPLETED stamp when STATUS is absent', async () => {
    const task = await parseVtodoToTask(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:x',
        'BEGIN:VTODO',
        'UID:done-1',
        'SUMMARY:Done already',
        'COMPLETED:20260401T120000Z',
        'END:VTODO',
        'END:VCALENDAR'
      ].join('\r\n'),
      'cal-tasks'
    )

    expect(task!.status).toBe('COMPLETED')
    expect(task!.percentComplete).toBe(100)
    expect(task!.completed).toBeDefined()
  })

  it('returns the recurring master only, without expanding it', async () => {
    const task = await parseVtodoToTask(RECURRING_ICS, 'cal-tasks')

    expect(task!.title).toBe('Water plants')
    expect(task!.due).toBe('2026-04-01')
    expect(task!.rawIcs).toContain('RRULE:FREQ=WEEKLY')
  })

  it('returns null for a resource that holds no VTODO', async () => {
    const veventOnly = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VEVENT',
      'UID:e1',
      'DTSTART:20260401T100000Z',
      'SUMMARY:Meeting',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n')

    expect(await parseVtodoToTask(veventOnly, 'cal-tasks')).toBeNull()
  })
})

describe('patchTodoIcs', () => {
  it('preserves X-MOZ props, VALARM and CREATED while updating managed fields', async () => {
    const patched = await patchTodoIcs(THUNDERBIRD_ICS, {
      ...baseTask,
      id: 'thunderbird-task-1@example.org',
      title: 'Write quarterly report (rev. 2)',
      description: 'Numbers for Q1 and Q2',
      due: '2026-03-20',
      priority: 1,
      status: 'IN-PROCESS',
      percentComplete: 40,
      categories: ['Work', 'Admin', 'Reports']
    })

    expect(findLine(patched, 'SUMMARY:')).toBe('SUMMARY:Write quarterly report (rev. 2)')
    expect(findLine(patched, 'DESCRIPTION:')).toBe('DESCRIPTION:Numbers for Q1 and Q2')
    expect(findLine(patched, 'DUE')).toBe('DUE;VALUE=DATE:20260320')
    expect(findLine(patched, 'PRIORITY:')).toBe('PRIORITY:1')
    expect(findLine(patched, 'STATUS:')).toBe('STATUS:IN-PROCESS')
    expect(findLine(patched, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:40')
    expect(findLine(patched, 'CATEGORIES:')).toBe('CATEGORIES:Work,Admin,Reports')

    // Unmodelled data survives verbatim.
    expect(patched).toContain('X-MOZ-GENERATION:3')
    expect(patched).toContain('X-MOZ-LASTACK:20260301T090000Z')
    expect(patched).toContain('X-MOZ-SNOOZE-TIME:20260316T070000Z')
    expect(patched).toContain('CREATED:20260301T080000Z')
    expect(patched).toContain('BEGIN:VALARM')
    expect(patched).toContain('TRIGGER:-PT15M')
    expect(patched).toContain('UID:thunderbird-task-1@example.org')
    // DTSTART is not editable in the UI, so the stored value is left alone.
    expect(findLine(patched, 'DTSTART')).toBe('DTSTART;TZID=Europe/Berlin:20260310T090000')
  })

  it('keeps the RRULE of a recurring task untouched', async () => {
    const patched = await patchTodoIcs(RECURRING_ICS, {
      ...baseTask,
      id: 'recurring-1',
      title: 'Water plants (renamed)',
      due: '2026-04-08'
    })

    expect(findLine(patched, 'SUMMARY:')).toBe('SUMMARY:Water plants (renamed)')
    expect(findLine(patched, 'DUE')).toBe('DUE;VALUE=DATE:20260408')
    expect(findLine(patched, 'RRULE:')).toBe('RRULE:FREQ=WEEKLY')
  })

  it('drops DUE and PRIORITY when they are cleared', async () => {
    const patched = await patchTodoIcs(APPLE_ICS, {
      ...baseTask,
      id: 'apple-reminder-1',
      title: 'Buy milk',
      due: undefined,
      priority: 0
    })

    expect(findLine(patched, 'DUE')).toBeUndefined()
    expect(findLine(patched, 'PRIORITY:')).toBeUndefined()
    expect(patched).toContain('X-APPLE-SORT-ORDER:731243118')
    expect(patched).toContain('X-APPLE-DEFAULT-ALARM:TRUE')
  })

  it('replaces a DURATION with the DUE it cannot coexist with', async () => {
    const withDuration = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:x',
      'BEGIN:VTODO',
      'UID:duration-1',
      'DTSTAMP:20260401T080000Z',
      'SUMMARY:Has a duration',
      'DTSTART:20260410T090000Z',
      'DURATION:PT1H',
      'END:VTODO',
      'END:VCALENDAR'
    ].join('\r\n')

    const patched = await patchTodoIcs(withDuration, {
      ...baseTask,
      id: 'duration-1',
      due: '2026-04-10'
    })

    expect(findLine(patched, 'DUE')).toBe('DUE;VALUE=DATE:20260410')
    expect(findLine(patched, 'DURATION')).toBeUndefined()
    // DTSTART of a task the UI does not edit is left untouched.
    expect(findLine(patched, 'DTSTART:')).toBe('DTSTART:20260410T090000Z')
  })

  it('writes a date-only DUE as VALUE=DATE with no TZID', async () => {
    const patched = await patchTodoIcs(MINIMAL_ICS, {
      ...baseTask,
      id: 'minimal-1',
      due: '2026-04-01'
    })

    expect(findLine(patched, 'DUE')).toBe('DUE;VALUE=DATE:20260401')
    expect(patched).not.toContain('BEGIN:VTIMEZONE')
  })

  describe('timed DUE', () => {
    // The writer tags wall-clock digits with the machine zone; pin the zone so
    // the assertion is host-independent.
    beforeEach(() => {
      vi.stubGlobal('Intl', {
        ...Intl,
        DateTimeFormat: function () {
          return { resolvedOptions: () => ({ timeZone: 'Europe/Berlin' }) }
        }
      } as any)
    })

    it('serialises a timed DUE with TZID and keeps the wall clock digits', async () => {
      const patched = await patchTodoIcs(MINIMAL_ICS, {
        ...baseTask,
        id: 'minimal-1',
        due: '2026-04-01 09:30'
      })

      expect(findLine(patched, 'DUE')).toBe('DUE;TZID=Europe/Berlin:20260401T093000')
    })
  })

  it('embeds a VTIMEZONE for a timed DUE', async () => {
    const ics = await buildTodoIcs({ ...baseTask, due: '2026-04-01 09:30' })

    expect(findLine(ics, 'DUE')).toMatch(/^DUE;TZID=[^:]+:20260401T093000$/)
    expect(ics).toContain('BEGIN:VTIMEZONE')
    expect(ics.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1)
  })
})

describe('buildTodoIcs', () => {
  it('creates a minimal VTODO in a well-formed VCALENDAR', async () => {
    const ics = await buildTodoIcs({ ...baseTask, id: 'new-task-1', title: 'Call the dentist' })

    expect(ics).toContain('BEGIN:VTODO')
    expect(findLine(ics, 'UID:')).toBe('UID:new-task-1')
    expect(findLine(ics, 'SUMMARY:')).toBe('SUMMARY:Call the dentist')
    expect(findLine(ics, 'STATUS:')).toBe('STATUS:NEEDS-ACTION')
    expect(findLine(ics, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:0')
    expect(findLine(ics, 'DTSTAMP:')).toBeDefined()
    // PRIORITY:0 must not be written — 0 means "undefined priority".
    expect(findLine(ics, 'PRIORITY:')).toBeUndefined()
    expect(ics).not.toContain('DUE')
  })

  it('writes priority and multi-valued CATEGORIES', async () => {
    const ics = await buildTodoIcs({
      ...baseTask,
      id: 'new-task-2',
      priority: 1,
      categories: ['Work', 'Admin']
    })

    expect(findLine(ics, 'PRIORITY:')).toBe('PRIORITY:1')
    expect(findLine(ics, 'CATEGORIES:')).toBe('CATEGORIES:Work,Admin')
  })

  it('writes a date-only DUE without TZID', async () => {
    const ics = await buildTodoIcs({ ...baseTask, id: 'new-task-3', due: '2026-05-04' })

    expect(findLine(ics, 'DUE')).toBe('DUE;VALUE=DATE:20260504')
    expect(ics).not.toContain('BEGIN:VTIMEZONE')
  })
})

describe('setTodoCompletedIcs', () => {
  const now = new Date('2026-04-02T10:00:00Z')

  it('marks the task completed and preserves foreign properties', async () => {
    const out = await setTodoCompletedIcs(THUNDERBIRD_ICS, true, now)

    expect(findLine(out, 'STATUS:')).toBe('STATUS:COMPLETED')
    expect(findLine(out, 'COMPLETED:')).toBe('COMPLETED:20260402T100000Z')
    expect(findLine(out, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:100')
    expect(out).toContain('X-MOZ-GENERATION:3')
    expect(out).toContain('BEGIN:VALARM')
    expect(findLine(out, 'DUE;TZID=Europe/Berlin:20260315T170000')).toBeDefined()
    expect(findLine(out, 'SUMMARY:')).toBe('SUMMARY:Write quarterly report')
  })

  it('reopening restores NEEDS-ACTION, removes COMPLETED and resets the percentage', async () => {
    const completed = await setTodoCompletedIcs(THUNDERBIRD_ICS, true, now)
    const reopened = await setTodoCompletedIcs(completed, false, now)

    expect(findLine(reopened, 'STATUS:')).toBe('STATUS:NEEDS-ACTION')
    expect(findLine(reopened, 'COMPLETED:')).toBeUndefined()
    expect(findLine(reopened, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:0')
    expect(reopened).toContain('X-MOZ-LASTACK:20260301T090000Z')
  })

  it('completes a minimal VTODO that has no STATUS or PERCENT-COMPLETE yet', async () => {
    const out = await setTodoCompletedIcs(MINIMAL_ICS, true, now)

    expect(findLine(out, 'STATUS:')).toBe('STATUS:COMPLETED')
    expect(findLine(out, 'COMPLETED:')).toBe('COMPLETED:20260402T100000Z')
    expect(findLine(out, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:100')
  })
})

describe('setTodoStatusIcs', () => {
  const now = new Date('2026-04-02T10:00:00Z')

  it('moves an in-process task to IN-PROCESS with 50 percent and preserves foreign props', async () => {
    const out = await setTodoStatusIcs(MINIMAL_ICS, 'IN-PROCESS', now)

    expect(findLine(out, 'STATUS:')).toBe('STATUS:IN-PROCESS')
    expect(findLine(out, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:50')
    expect(findLine(out, 'COMPLETED:')).toBeUndefined()
    expect(out).toContain('SUMMARY:Minimal task')
  })

  it('keeps an existing percentage between 1 and 99 when moving to IN-PROCESS', async () => {
    const out = await setTodoStatusIcs(THUNDERBIRD_ICS, 'IN-PROCESS', now)

    expect(findLine(out, 'STATUS:')).toBe('STATUS:IN-PROCESS')
    expect(findLine(out, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:40')
    expect(out).toContain('X-MOZ-GENERATION:3')
  })

  it('cancels a completed task, clears COMPLETED and resets the percentage', async () => {
    const completed = await setTodoCompletedIcs(THUNDERBIRD_ICS, true, now)
    const out = await setTodoStatusIcs(completed, 'CANCELLED', now)

    expect(findLine(out, 'STATUS:')).toBe('STATUS:CANCELLED')
    expect(findLine(out, 'COMPLETED:')).toBeUndefined()
    expect(findLine(out, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:0')
    expect(out).toContain('BEGIN:VALARM')
  })

  it('keeps the original COMPLETED timestamp when already completed', async () => {
    const completed = await setTodoCompletedIcs(THUNDERBIRD_ICS, true, now)
    const later = new Date('2026-04-03T10:00:00Z')
    const out = await setTodoStatusIcs(completed, 'COMPLETED', later)

    expect(findLine(out, 'STATUS:')).toBe('STATUS:COMPLETED')
    expect(findLine(out, 'COMPLETED:')).toBe('COMPLETED:20260402T100000Z')
    expect(findLine(out, 'PERCENT-COMPLETE:')).toBe('PERCENT-COMPLETE:100')
  })
})

function task(overrides: Partial<Task>): Task {
  return {
    id: 't',
    title: 'Task',
    priority: 0,
    status: 'NEEDS-ACTION',
    percentComplete: 0,
    calendarId: 'cal',
    ...overrides
  }
}

describe('filterTasks / sortTasks', () => {
  const open = task({ id: 'open', title: 'Open task', due: '2026-05-02' })
  const openNoDue = task({ id: 'no-due', title: 'Someday' })
  const completed = task({ id: 'done', title: 'Done', status: 'COMPLETED', due: '2026-05-01' })
  const cancelled = task({ id: 'cancelled', title: 'Cancelled', status: 'CANCELLED' })
  const all = [open, openNoDue, completed, cancelled]

  it('treats COMPLETED and CANCELLED as done', () => {
    expect(isTaskDone(open)).toBe(false)
    expect(isTaskDone(completed)).toBe(true)
    expect(isTaskDone(cancelled)).toBe(true)
  })

  it('filters open, completed and all', () => {
    expect(filterTasks(all, 'open').map((t) => t.id)).toEqual(['open', 'no-due'])
    expect(filterTasks(all, 'completed').map((t) => t.id)).toEqual(['done', 'cancelled'])
    expect(filterTasks(all, 'all').map((t) => t.id)).toEqual([
      'open',
      'no-due',
      'done',
      'cancelled'
    ])
  })

  it('sorts by due date with undated tasks last, then by priority', () => {
    const sorted = sortTasks([
      task({ id: 'none-priority', due: '2026-05-03', priority: 0 }),
      task({ id: 'later', due: '2026-05-04', priority: 1 }),
      task({ id: 'high', due: '2026-05-03', priority: 1 }),
      task({ id: 'low', due: '2026-05-03', priority: 9 }),
      task({ id: 'undated', priority: 1 }),
      task({ id: 'earliest', due: '2026-05-01', priority: 5 })
    ])

    expect(sorted.map((t) => t.id)).toEqual([
      'earliest',
      'high',
      'low',
      'none-priority',
      'later',
      'undated'
    ])
  })

  it('does not mutate its input', () => {
    const input = [task({ id: 'b', due: '2026-05-02' }), task({ id: 'a', due: '2026-05-01' })]
    sortTasks(input)
    filterTasks(input, 'open')
    expect(input.map((t) => t.id)).toEqual(['b', 'a'])
  })
})

describe('supportsTasks', () => {
  function responseFor(propXml: string): Element {
    const doc = new DOMParser().parseFromString(
      `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response>
          <d:href>/dav/cal/user-1/cal/</d:href>
          <d:propstat><d:prop>${propXml}</d:prop></d:propstat>
        </d:response>
      </d:multistatus>`,
      'application/xml'
    )
    return doc.getElementsByTagName('*')[0]
  }

  it('accepts a calendar that lists VTODO in its component set', () => {
    const el = responseFor(
      '<c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="VTODO"/></c:supported-calendar-component-set>'
    )
    expect(supportsTasks(el)).toBe(true)
  })

  it('rejects a calendar that only advertises VEVENT', () => {
    const el = responseFor(
      '<c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="VJOURNAL"/></c:supported-calendar-component-set>'
    )
    expect(supportsTasks(el)).toBe(false)
  })

  it('accepts an absent component set (server default)', () => {
    expect(supportsTasks(responseFor('<d:displayname>Calendar</d:displayname>'))).toBe(true)
  })

  it('accepts an empty component set element', () => {
    expect(supportsTasks(responseFor('<c:supported-calendar-component-set/>'))).toBe(true)
  })
})

describe('buildTaskQueryBody', () => {
  it('filters on VTODO inside VCALENDAR', () => {
    const body = buildTaskQueryBody()

    expect(body).toContain('<c:comp-filter name="VCALENDAR">')
    expect(body).toContain('<c:comp-filter name="VTODO"/>')
    expect(body).not.toContain('VEVENT')
    expect(body).toContain('<d:getetag/>')
    expect(body).toContain('<c:calendar-data/>')
  })
})

// ── Service CRUD against a stubbed Radicale ─────────────────────────────────

const ORIGIN = 'http://localhost:3000'
const CAL_TASKS = `${ORIGIN}/dav/cal/user-1/tasks/`
const CAL_EVENTS = `${ORIGIN}/dav/cal/user-1/events/`
const CAL_APPLE = `${ORIGIN}/dav/cal/user-1/reminders/`

const principalXml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/cal/</d:href>
    <d:propstat>
      <d:prop>
        <d:current-user-principal><d:href>/dav/cal/user-1/</d:href></d:current-user-principal>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`

const calendarsXml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:x="http://apple.com/ns/ical/">
  <d:response>
    <d:href>${CAL_TASKS}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:displayname>Tasks</d:displayname>
        <c:supported-calendar-component-set>
          <c:comp name="VEVENT"/>
          <c:comp name="VTODO"/>
        </c:supported-calendar-component-set>
        <c:calendar-color>#FF0000FF</c:calendar-color>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>${CAL_EVENTS}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:displayname>Events only</d:displayname>
        <c:supported-calendar-component-set>
          <c:comp name="VEVENT"/>
        </c:supported-calendar-component-set>
        <c:calendar-color>#0000FFFF</c:calendar-color>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>${CAL_APPLE}</d:href>
    <d:propstat>
      <d:prop>
        <c:calendar-color/>
      </d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:displayname>Reminders</d:displayname>
        <x:calendar-color>#00FF00FF</x:calendar-color>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`

function reportXml(calendarUrl: string): string {
  const resources =
    calendarUrl === CAL_TASKS
      ? [
          {
            href: `${CAL_TASKS}thunderbird-task-1%40example.org.ics`,
            etag: '"etag-tb"',
            data: THUNDERBIRD_ICS
          },
          { href: `${CAL_TASKS}recurring-1.ics`, etag: '"etag-rec"', data: RECURRING_ICS }
        ]
      : [{ href: `${CAL_APPLE}apple-reminder-1.ics`, etag: '"etag-apple"', data: APPLE_ICS }]

  const responses = resources
    .map(
      (r) => `  <d:response>
    <d:href>${r.href}</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>${r.etag}</d:getetag>
        <c:calendar-data>${r.data}</c:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>`
    )
    .join('\n')

  return `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
${responses}
</d:multistatus>`
}

interface FetchStubOptions {
  putStatus?: number
  deleteStatus?: number
  putEtag?: string
}

/**
 * Mutable fake-server state: tests can add collections to the discovery
 * (lists created later) or fail single collections / gate the first REPORT
 * (concurrent operations).
 */
function stubFetch(options: FetchStubOptions = {}) {
  const calls: Array<{ url: string; method: string; headers: Headers; body: string }> = []
  const stub = {
    /** Swapped by a test to change what the next discovery returns. */
    calendarsXmlText: calendarsXml,
    /** Calendars whose VTODO REPORT answers 500. */
    reportFailUrls: new Set<string>(),
    /** Optional gate every VTODO REPORT waits for. */
    reportGate: null as null | (() => Promise<void>),
    taskPageHandler: null as null | ((url: string) => unknown)
  }

  const fetchMock = vi.fn(async (url: any, init: any = {}) => {
    const method = String(init.method || 'GET')
    const body = String(init.body ?? '')
    const urlPath = String(url).split('?')[0]
    calls.push({ url: String(url), method, headers: new Headers(init.headers), body })

    const respond = (status: number, text = '', headers: Record<string, string> = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      headers: new Headers(headers)
    })

    if (method === 'PROPFIND') {
      return respond(
        207,
        body.includes('current-user-principal') ? principalXml : stub.calendarsXmlText
      )
    }
    if (urlPath.includes('/_tasks/query')) {
      if (!stub.taskPageHandler) return respond(404)
      const payload = stub.taskPageHandler(String(url))
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
        json: async () => payload,
        headers: new Headers({ 'Content-Type': 'application/json' })
      }
    }
    if (method === 'REPORT') {
      if (stub.reportGate) await stub.reportGate()
      if (stub.reportFailUrls.has(urlPath)) return respond(500)
      return respond(207, reportXml(urlPath))
    }
    if (method === 'PUT') {
      return respond(options.putStatus ?? 201, '', { ETag: options.putEtag ?? '"etag-new"' })
    }
    if (method === 'DELETE') return respond(options.deleteStatus ?? 204)
    return respond(404)
  })

  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, calls, stub }
}

async function loadedService() {
  const service = useTasksService()
  await service.fetchCalendars()
  await service.fetchTasks()
  return service
}
