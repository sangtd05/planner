import { describe, expect, it } from 'vitest'
import {
  alertsToReminders,
  eventToJscalCreate,
  eventToJscalPatch,
  jscalRruleToString,
  jscalendarToEvent,
  jscalendarToTask,
  mergeAlerts,
  parseDurationSeconds,
  rruleStringToJscal,
  taskToJscalCreate,
  taskToJscalPatch
} from '../../src/jmap/jscalendar'
import {
  applyJscardPatchToRaw,
  contactToJscardCreate,
  contactToJscardPatch,
  jscardToContact
} from '../../src/jmap/jscontact'
import type { CalendarEvent, Contact, Task } from '../../src/types'

describe('JSCalendar event mapping', () => {
  const raw = {
    '@type': 'Event',
    id: 'evt-1',
    uid: 'uid-1',
    calendarIds: { cal1: true },
    title: 'Team sync',
    description: 'Weekly',
    start: '2027-03-10T10:00:00',
    duration: 'PT1H30M',
    timeZone: 'Asia/Ho_Chi_Minh',
    showWithoutTime: false,
    locations: { l1: { name: 'Office' } },
    mainLocationId: 'l1',
    alerts: {
      a1: {
        '@type': 'Alert',
        action: 'display',
        trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' }
      },
      a2: {
        '@type': 'Alert',
        action: 'email',
        trigger: { '@type': 'OffsetTrigger', offset: '-PT1H', relativeTo: 'start' }
      }
    },
    recurrenceRule: { frequency: 'weekly', interval: 2, byDay: [{ day: 'mo' }, { day: 'fr' }] },
    participants: {
      p1: { email: 'owner@example.test', roles: { owner: true }, name: 'Owner' },
      p2: {
        email: 'guest@example.test',
        roles: { required: true },
        participationStatus: 'accepted',
        name: 'Guest'
      }
    }
  }

  it('maps a JMAP event to the Planner model', () => {
    const event = jscalendarToEvent(raw, 'fallback')
    expect(event.id).toBe('uid-1')
    expect(event.calendarId).toBe('cal1')
    expect(event.title).toBe('Team sync')
    expect(event.location).toBe('Office')
    expect(event.jmapId).toBe('evt-1')
    expect(event.isAllDay).toBe(false)
    expect(event.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR')
    expect(event.reminders).toEqual([15])
    expect(event.organizer).toEqual({ email: 'owner@example.test', name: 'Owner' })
    expect(event.attendees).toEqual([
      { email: 'guest@example.test', name: 'Guest', partstat: 'ACCEPTED', role: 'REQ-PARTICIPANT' }
    ])
  })

  it('maps expanded occurrences and all-day events', () => {
    const occurrence = jscalendarToEvent({
      ...raw,
      id: 'synthetic-1',
      baseEventId: 'evt-1',
      recurrenceId: '2027-03-10T10:00:00',
      recurrenceRule: null
    })
    expect(occurrence.id).toBe('uid-1_2027-03-10T10:00:00')
    expect(occurrence.recurringEventId).toBe('uid-1')
    expect(occurrence.recurrenceId).toBe('2027-03-10T10:00:00')
    expect(occurrence.baseJmapId).toBe('evt-1')
    expect(occurrence.rrule).toBeUndefined()

    const allDay = jscalendarToEvent({
      '@type': 'Event',
      id: 'e2',
      uid: 'u2',
      calendarIds: { cal1: true },
      title: 'Holiday',
      start: '2027-06-07T00:00:00',
      duration: 'P2D',
      showWithoutTime: true
    })
    expect(allDay.start).toBe('2027-06-07')
    expect(allDay.end).toBe('2027-06-09')
    expect(allDay.isAllDay).toBe(true)
  })

  it('builds create and patch objects with alerts and recurrence', () => {
    const model: CalendarEvent = {
      id: 'new-uid',
      title: 'New event',
      start: '2027-03-10 10:00',
      end: '2027-03-10 11:30',
      description: 'Desc',
      location: 'Room',
      calendarId: 'cal1',
      isAllDay: false,
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=5',
      reminders: [15, 60]
    }
    const create = eventToJscalCreate(model)
    expect(create).toMatchObject({
      '@type': 'Event',
      uid: 'new-uid',
      title: 'New event',
      start: '2027-03-10T10:00:00',
      duration: 'PT1H30M',
      showWithoutTime: false,
      calendarIds: { cal1: true }
    })
    expect(create.recurrenceRule).toEqual({
      frequency: 'weekly',
      interval: 2,
      byDay: [{ day: 'mo' }, { day: 'fr' }],
      count: 5
    })
    expect(Object.values(create.alerts as Record<string, unknown>)).toHaveLength(2)

    const patch = eventToJscalPatch(
      { ...model, reminders: [60] },
      {
        currentAlerts: {
          a1: { action: 'display', trigger: { offset: '-PT15M', relativeTo: 'start' } },
          a2: {
            action: 'display',
            trigger: { offset: '-PT1H', relativeTo: 'start' },
            acknowledged: '2027-01-01T00:00:00Z'
          },
          mail1: { action: 'email', trigger: { offset: '-PT1H' } }
        }
      }
    )
    expect(patch.currentAlerts).toBeUndefined()
    expect(patch.timeZone).toBeTruthy()
    const alerts = patch.alerts as Record<string, Record<string, unknown>>
    expect(alerts.a2.acknowledged).toBe('2027-01-01T00:00:00Z')
    expect(alerts.mail1.action).toBe('email')
    expect(alerts.a1).toBeUndefined()
  })

  it('round-trips simple recurrence rules and durations', () => {
    expect(parseDurationSeconds('PT1H30M')).toBe(5400)
    expect(parseDurationSeconds('-P1DT2H')).toBe(-93600)
    expect(rruleStringToJscal('FREQ=MONTHLY;BYMONTHDAY=1,15;UNTIL=20271231T000000Z')).toEqual({
      frequency: 'monthly',
      interval: 1,
      byMonthDay: [1, 15],
      until: '2027-12-31T00:00:00Z'
    })
    expect(jscalRruleToString({ frequency: 'yearly', interval: 1, byMonth: ['1'] })).toBe(
      'FREQ=YEARLY;BYMONTH=1'
    )
  })

  it('merges display alerts without dropping other alarm types', () => {
    expect(alertsToReminders(raw.alerts, 5400)).toEqual([15])
    const merged = mergeAlerts(
      {
        a1: { action: 'display', trigger: { offset: '-PT10M', relativeTo: 'start' } },
        mail: { action: 'email', trigger: { offset: '-PT1H' } }
      },
      [10, 30]
    )
    expect(merged).not.toBeNull()
    expect(Object.values(merged!).map((alert) => alert.action)).toContain('email')
  })
})

describe('JSCalendar task mapping', () => {
  const task = jscalendarToTask(
    {
      '@type': 'Task',
      id: 'task-1',
      uid: 'task-uid',
      calendarIds: { cal1: true },
      title: 'Fix report',
      description: 'Details',
      due: '2027-05-01T00:00:00',
      showWithoutTime: true,
      progress: 'in-process',
      priority: 3,
      keywords: { work: true, urgent: true },
      alerts: {
        a1: { action: 'display', trigger: { offset: '-PT30M', relativeTo: 'start' } }
      }
    },
    'cal1'
  )

  it('maps a JMAP Task to the Planner task model', () => {
    expect(task).toMatchObject({
      id: 'task-uid',
      title: 'Fix report',
      due: '2027-05-01',
      status: 'IN-PROCESS',
      percentComplete: 50,
      priority: 3,
      calendarId: 'cal1',
      categories: ['work', 'urgent'],
      reminders: [30],
      jmapId: 'task-1'
    })
  })

  it('creates and patches tasks with progressUpdated on completion', () => {
    const model: Task = {
      id: 'new-task',
      title: 'New task',
      due: '2027-05-02',
      status: 'NEEDS-ACTION',
      percentComplete: 0,
      priority: 1,
      calendarId: 'cal1',
      reminders: [15]
    }
    const create = taskToJscalCreate(model)
    expect(create).toMatchObject({
      '@type': 'Task',
      uid: 'new-task',
      progress: 'needs-action',
      due: '2027-05-02T00:00:00',
      showWithoutTime: true,
      priority: 1
    })
    expect(create.alerts).toBeDefined()
    expect(create.progressUpdated).toBeUndefined()

    const done = taskToJscalPatch({ ...model, status: 'COMPLETED' }, model)
    expect(done.progress).toBe('completed')
    expect(typeof done.progressUpdated).toBe('string')

    const reopen = taskToJscalPatch({ ...model, status: 'NEEDS-ACTION' }, { ...model, status: 'COMPLETED' })
    expect(reopen.progressUpdated).toBeNull()
  })
})

describe('JSContact mapping', () => {
  it('maps JSContact cards to the Planner contact model including photo and birthday', async () => {
    const contact = await jscardToContact(
      {
        '@type': 'Card',
        id: 'card-1',
        uid: 'contact-uid',
        name: {
          full: 'Live Person',
          components: [
            { kind: 'surname', value: 'Person' },
            { kind: 'given', value: 'Live' }
          ]
        },
        emails: { e1: { address: 'live@example.test', contexts: { work: true } } },
        phones: { p1: { number: '+84901234567', features: { mobile: true } } },
        addresses: {
          a1: {
            contexts: { private: true },
            street: '123 Main',
            locality: 'Hanoi',
            region: 'HN',
            postcode: '100000',
            country: 'Vietnam'
          }
        },
        organizations: { o1: { name: 'ACME' } },
        titles: { t1: { name: 'Dev' } },
        notes: { n1: { note: 'hello' } },
        keywords: { friends: true },
        anniversaries: {
          b1: { kind: 'birth', date: { '@type': 'PartialDate', year: 1990, month: 5, day: 10 } }
        },
        media: { m1: { kind: 'photo', blobId: 'blob-1', mediaType: 'image/png' } }
      },
      { loadPhoto: async () => 'data:image/png;base64,AAAA' }
    )

    expect(contact).toMatchObject({
      id: 'contact-uid',
      displayName: 'Live Person',
      firstName: 'Live',
      lastName: 'Person',
      organization: 'ACME',
      title: 'Dev',
      notes: 'hello',
      birthday: '1990-05-10',
      categories: ['friends'],
      photo: 'data:image/png;base64,AAAA',
      jmapId: 'card-1'
    })
    expect(contact.emails).toEqual([{ type: 'work', value: 'live@example.test' }])
    expect(contact.phones).toEqual([{ type: 'cell', value: '+84901234567' }])
    expect(contact.addresses[0]).toMatchObject({ type: 'home', city: 'Hanoi', country: 'Vietnam' })
  })

  it('creates and patches JSContact cards while preserving raw fields', () => {
    const model: Contact = {
      id: 'contact-2',
      displayName: 'Ada Lovelace',
      firstName: 'Ada',
      lastName: 'Lovelace',
      emails: [{ type: 'work', value: 'ada@example.test' }],
      phones: [{ type: 'cell', value: '+84123456789' }],
      addresses: [{ type: 'home', street: '1 Street', city: 'Hanoi', region: '', postalCode: '', country: 'VN' }],
      organization: 'Analytical',
      title: 'Engineer',
      notes: 'note',
      categories: ['team'],
      birthday: '--12-10',
      photo: 'data:image/png;base64,AAAA'
    }
    const card = contactToJscardCreate(model, 'book-1')
    expect(card).toMatchObject({
      '@type': 'Card',
      uid: 'contact-2',
      addressBookIds: { 'book-1': true }
    })
    expect((card.anniversaries as Record<string, Record<string, unknown>>).b1.date).toEqual({
      '@type': 'PartialDate',
      month: 12,
      day: 10
    })
    expect((card.media as Record<string, Record<string, unknown>>).m1.uri).toBe(
      'data:image/png;base64,AAAA'
    )

    const patch = contactToJscardPatch({ ...model, organization: '' })
    expect(patch.organizations).toBeNull()
    const raw = { id: 'card-2', organizations: { o1: { name: 'Old' } }, custom: 'keep' }
    const next = applyJscardPatchToRaw(raw, patch)
    expect(next.organizations).toBeUndefined()
    expect(next.custom).toBe('keep')
    expect(next.name).toBeTruthy()
  })
})
