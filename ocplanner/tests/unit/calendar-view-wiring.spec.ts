// @vitest-environment happy-dom
/**
 * The view wiring: `views/Calendar.vue` takes its grid configuration and its
 * new-event defaults from the synced settings, handles the `?open=<href>` deep
 * link (reminder clicks) and is wrapped in `ConnectionGate`.
 *
 * @event-calendar is replaced by a recording fake: the assertions are about the
 * options the view *chose*, not about the library rendering a grid.
 */
import { setMockSettingsDocument } from './fixtures/settingsStoreMock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'

const settingsState = vi.hoisted(() => ({
  doc: {} as Record<string, unknown>,
  locked: [] as string[],
  admin: {} as Record<string, unknown>,
  calls: [] as Array<[string, unknown]>,
  loaded: true,
  error: null as string | null,
  docRef: undefined as unknown as { value: Record<string, unknown> } | undefined
}))

const routeState = vi.hoisted(() => ({
  path: '/planner/calendar',
  query: {} as Record<string, unknown>,
  hash: ''
}))

const probe = vi.hoisted(() => ({
  outcome: null as unknown as { value: string }
}))

const refreshReminders = vi.hoisted(() => vi.fn())

/** Options every `createCalendar` call received, plus the `setOption` calls. */
const ec = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
  setOptions: [] as Array<[string, unknown]>,
  destroyed: 0
}))

vi.mock('@event-calendar/core', () => {
  const fake = (): unknown => ({
    setOption: (name: string, value: unknown): number => ec.setOptions.push([name, value]),
    unselect: (): undefined => undefined
  })
  return {
    createCalendar: (_el: unknown, _plugins: unknown, options: Record<string, unknown>) => {
      ec.created.push(options)
      return fake()
    },
    destroyCalendar: () => {
      ec.destroyed++
    },
    TimeGrid: {},
    DayGrid: {},
    List: {},
    Interaction: {}
  }
})

vi.mock('vue3-gettext', () => ({
  useGettext: () => ({ $gettext: (text: string) => text, current: 'en' })
}))

vi.mock('@opencloud-eu/web-pkg', () => ({
  useMessages: () => ({ showMessage: vi.fn(), showErrorMessage: vi.fn() }),
  useModals: () => ({ dispatchModal: vi.fn() }),
  useRoute: () => ({
    get value() {
      return routeState
    }
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useAbility: () => ({ can: () => false }),
  getLocaleFromLanguage: () => 'de'
}))

vi.mock('../../src/settings/settingsStore', async () => {
  const { createSettingsStoreMock } = await import('./fixtures/settingsStoreMock')
  return createSettingsStoreMock(settingsState)
})

vi.mock('../../src/composables/useConnectionProbe', async () => {
  const { ref: vueRef } = await import('vue')
  const outcome = vueRef<string>('ok')
  probe.outcome = outcome as unknown as { value: string }
  return {
    useConnectionProbe: () => ({
      outcome,
      probing: vueRef(false),
      lastResult: vueRef(null),
      retest: async (): Promise<void> => undefined
    }),
    probeOutcomeForStatus: () => 'ok'
  }
})

vi.mock('../../src/setup/reminders', () => ({
  refreshReminders,
  startReminderWiring: (): (() => void) => (): void => undefined
}))

import CalendarView from '../../src/views/Calendar.vue'

const ORIGIN = 'http://localhost:3000'
const CAL_PERSONAL = `${ORIGIN}/dav/cal/user-1/personal/`
const CAL_WORK = `${ORIGIN}/dav/cal/user-1/work/`

const principalXml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/cal/</d:href>
    <d:propstat>
      <d:prop><d:current-user-principal><d:href>/dav/cal/user-1/</d:href></d:current-user-principal></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`

function calendarsXml(): string {
  return `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>${CAL_PERSONAL}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:displayname>Personal</d:displayname>
        <c:calendar-color>#00677FFF</c:calendar-color>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>${CAL_WORK}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:displayname>Work</d:displayname>
        <c:calendar-color>#FF0000FF</c:calendar-color>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`
}

const MEETING_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Test//EN',
  'BEGIN:VEVENT',
  'UID:meeting-1',
  'DTSTAMP:20260601T080000Z',
  'DTSTART;VALUE=DATE:20260607',
  'DTEND;VALUE=DATE:20260608',
  'SUMMARY:Board meeting',
  'END:VEVENT',
  'END:VCALENDAR'
].join('\r\n')

const reportXml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>${CAL_PERSONAL}meeting-1.ics</d:href>
    <d:propstat>
      <d:prop><d:getetag>"e1"</d:getetag><c:calendar-data>${MEETING_ICS}</c:calendar-data></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`

function stubFetch(): Array<{ method: string; url: string; body: string }> {
  const calls: Array<{ method: string; url: string; body: string }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init: any = {}) => {
      const method = String(init.method || 'GET')
      const body = String(init.body ?? '')
      calls.push({ method, url: String(url), body })
      const respond = (status: number, text = '', headers: Record<string, string> = {}) => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
        headers: new Headers(headers)
      })
      if (method === 'PROPFIND') {
        if (body.includes('current-user-principal')) return respond(207, principalXml)
        return respond(207, calendarsXml())
      }
      if (method === 'REPORT') return respond(207, reportXml)
      if (method === 'PUT') return respond(201, '', { ETag: '"etag-new"' })
      if (method === 'DELETE') return respond(204)
      return respond(404)
    })
  )
  return calls
}

const EventDialogStub = defineComponent({
  name: 'EventDialog',
  props: {
    open: { type: Boolean, default: false },
    event: { type: Object, default: null },
    defaults: { type: Object, default: null },
    calendars: { type: Array, default: (): unknown[] => [] }
  },
  emits: ['save', 'close', 'duplicate', 'delete'],
  setup(props) {
    return () =>
      h('div', {
        class: 'event-dialog-stub',
        'data-open': String(props.open),
        'data-title': (props.event as { title?: string } | null)?.title ?? '',
        'data-defaults': JSON.stringify(props.defaults ?? {})
      })
  }
})

let wrapper: VueWrapper | null = null

async function mountCalendar(): Promise<VueWrapper> {
  wrapper = mount(CalendarView, {
    global: {
      stubs: {
        EventDialog: EventDialogStub,
        EventSearch: true,
        MoveConfirmDialog: true,
        RecurrenceScopeDialog: true,
        StackPopover: true,
        PageHeaderActions: true,
        'oc-icon': true,
        'oc-button': true,
        'oc-spinner': true
      }
    },
    attachTo: document.body
  })
  // The load is PROPFIND → PROPFIND → REPORT → ical.js import.
  await vi.waitFor(() => expect(ec.created.length).toBeGreaterThan(0), { timeout: 10_000 })
  return wrapper
}

function createdOptions(): Record<string, unknown> {
  return ec.created[ec.created.length - 1]
}

beforeEach(() => {
  setMockSettingsDocument(settingsState, {})
  settingsState.locked = []
  settingsState.admin = {}
  settingsState.calls = []
  settingsState.loaded = true
  settingsState.error = null
  routeState.query = {}
  routeState.path = '/planner/calendar'
  probe.outcome.value = 'ok'
  ec.created = []
  ec.setOptions = []
  ec.destroyed = 0
  refreshReminders.mockClear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('Calendar view honours the calendar settings', () => {
  it('defaultView month mounts month view', async () => {
    setMockSettingsDocument(settingsState, { calendar: { defaultView: 'month' } })
    stubFetch()
    await mountCalendar()

    expect(createdOptions().view).toBe('dayGridMonth')
  })

  it("dayStart 08:00 → scrollTime 08:00:00 and weekStart 'locale' keeps the app's rule", async () => {
    setMockSettingsDocument(settingsState, {
      general: { formatRegion: 'DE' },
      calendar: { dayStart: '08:00', weekStart: 'locale' }
    })
    stubFetch()
    await mountCalendar()

    expect(createdOptions().scrollTime).toBe('08:00:00')
    // English UI + German format region (en-DE) → Monday: the week start follows the region.
    expect(createdOptions().firstDay).toBe(1)
    // …and the grid formats with en-DE (English names, 24 h), not the bare UI language.
    expect(createdOptions().locale).toBe('en-DE')
  })

  it('weekNumbers false → option false and showWeekends false → hiddenDays [0,6]', async () => {
    setMockSettingsDocument(settingsState, {
      calendar: { weekNumbers: false, showWeekends: false }
    })
    stubFetch()
    await mountCalendar()

    expect(createdOptions().weekNumbers).toBe(false)
    expect(createdOptions().hiddenDays).toEqual([0, 6])
  })

  it('applies a settings change live through setOption (no re-mount)', async () => {
    stubFetch()
    await mountCalendar()
    const mounted = ec.created.length

    // Change the setting after mount: the view pushes it into the running grid.
    setMockSettingsDocument(settingsState, {
      calendar: { defaultView: 'month', showWeekends: false }
    })
    await vi.waitFor(() => expect(ec.setOptions.length).toBeGreaterThan(0), { timeout: 10_000 })

    expect(ec.setOptions).toContainEqual(['view', 'dayGridMonth'])
    expect(ec.setOptions).toContainEqual(['hiddenDays', [0, 6]])
    expect(ec.created).toHaveLength(mounted)
  })

  it('new events get defaultDuration, defaultReminders and defaultCalendar', async () => {
    setMockSettingsDocument(settingsState, {
      calendar: { defaultDuration: 30, defaultReminders: [15], defaultCalendar: CAL_WORK }
    })
    stubFetch()
    const view = await mountCalendar()

    const defaults = view.findComponent(EventDialogStub).props('defaults') as {
      durationMinutes?: number
      reminders?: number[]
      calendarUrl?: string
    }
    expect(defaults.durationMinutes).toBe(30)
    expect(defaults.reminders).toEqual([15])
    // The configured default calendar exists, so it is preselected.
    expect(defaults.calendarUrl).toBe(CAL_WORK)
  })
})

describe('Calendar touch support', () => {
  /** `window.matchMedia` stub: `(pointer: coarse)` as asked, nothing else. */
  function stubPointer(coarse: boolean): void {
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: coarse && query.includes('pointer: coarse'),
          media: query,
          onchange: null,
          addEventListener: (): void => undefined,
          removeEventListener: (): void => undefined,
          addListener: (): void => undefined,
          removeListener: (): void => undefined,
          dispatchEvent: (): boolean => false
        }) as unknown as MediaQueryList
    )
  }

  function stubVibrate(): ReturnType<typeof vi.fn> {
    const vibrate = vi.fn(() => true)
    Object.defineProperty(Navigator.prototype, 'vibrate', {
      value: vibrate,
      configurable: true,
      writable: true
    })
    return vibrate
  }

  const originalVibrate = Object.getOwnPropertyDescriptor(Navigator.prototype, 'vibrate')

  afterEach(() => {
    if (originalVibrate) Object.defineProperty(Navigator.prototype, 'vibrate', originalVibrate)
    else delete (Navigator.prototype as { vibrate?: unknown }).vibrate
  })

  it('creates the grid with a 350 ms long press and the mouse options untouched', async () => {
    stubFetch()
    await mountCalendar()

    const options = createdOptions()
    expect(options.longPressDelay).toBe(350)
    // Touch is allowed to move events/resize/select at all (unchanged), and the
    // per-action delays stay unset so `longPressDelay` covers all three.
    expect(options.editable).toBe(true)
    expect(options.selectable).toBe(true)
    expect(options.eventLongPressDelay).toBeUndefined()
    expect(options.selectLongPressDelay).toBeUndefined()
    // Mouse-only thresholds keep their library defaults (5 px, immediate drag).
    expect(options.eventDragMinDistance).toBeUndefined()
    expect(options.selectMinDistance).toBeUndefined()
  })

  it('vibrates when a drag starts on a touch screen only', async () => {
    stubFetch()
    await mountCalendar()
    const options = createdOptions()

    const vibrate = stubVibrate()
    stubPointer(true)
    const start = options.eventDragStart as (info: { jsEvent: { pointerType: string } }) => void
    const resize = options.eventResizeStart as (info: { jsEvent: { pointerType: string } }) => void

    start({ jsEvent: { pointerType: 'touch' } })
    resize({ jsEvent: { pointerType: 'touch' } })
    expect(vibrate).toHaveBeenCalledTimes(2)
    expect(vibrate).toHaveBeenCalledWith(10)

    // A mouse drag on a touchscreen laptop must not buzz, and a fine pointer
    // (desktop) never reaches the vibrate call at all.
    vibrate.mockClear()
    start({ jsEvent: { pointerType: 'mouse' } })
    expect(vibrate).not.toHaveBeenCalled()

    stubPointer(false)
    start({ jsEvent: { pointerType: 'touch' } })
    expect(vibrate).not.toHaveBeenCalled()
  })
})

describe('Calendar grid readability options', () => {
  it('enables the now indicator and keeps overlaps non-staggered', async () => {
    stubFetch()
    await mountCalendar()

    const options = createdOptions()
    expect(options.nowIndicator).toBe(true)
    expect(options.slotEventOverlap).toBe(false)
  })

  it('renders time-grid timed events with both time variants (height decides via CSS class)', async () => {
    stubFetch()
    await mountCalendar()

    const content = createdOptions().eventContent as (info: {
      event: { id: string; title: string; start: Date; end: Date; allDay?: boolean }
      timeText: string
      view?: { type?: string }
    }) => { html: string } | undefined
    expect(typeof content).toBe('function')

    const timed = content({
      event: {
        id: 'x',
        title: 'Standup <b>',
        start: new Date(2026, 5, 7, 9, 30),
        end: new Date(2026, 5, 7, 9, 45),
        allDay: false
      },
      timeText: '9:30 – 9:45',
      view: { type: 'timeGridWeek' }
    })
    expect(timed?.html).toContain('ec-event-time--range">9:30 – 9:45<')
    expect(timed?.html).toContain('ec-event-time--start">')
    expect(timed?.html).toContain('Standup &lt;b&gt;')

    // All-day events and other views keep the library's default rendering.
    const allDay = content({
      event: {
        id: 'y',
        title: 'Holiday',
        start: new Date(2026, 5, 7),
        end: new Date(2026, 5, 8),
        allDay: true
      },
      timeText: '',
      view: { type: 'timeGridWeek' }
    })
    expect(allDay).toBeUndefined()
    const month = content({
      event: { id: 'y', title: 'Holiday', start: new Date(2026, 5, 7), end: new Date(2026, 5, 8) },
      timeText: '9:30 – 9:45',
      view: { type: 'dayGridMonth' }
    })
    expect(month).toBeUndefined()
  })

  it('binds the hover/focus tooltip from eventDidMount', async () => {
    stubFetch()
    await mountCalendar()

    const options = createdOptions()
    expect(typeof options.eventDidMount).toBe('function')
    // The tooltip element exists once (role="tooltip") and the stack events
    // are excluded — regular events get listeners on their block.
    expect(document.getElementById('ec-event-tooltip')?.getAttribute('role')).toBe('tooltip')
  })
})

describe('Calendar toolbar structure', () => {
  it('puts "New event" last (rightmost) in the actions row, after search and the date field', async () => {
    stubFetch()
    const view = await mountCalendar()

    const actions = view.find('.toolbar-actions')
    expect(actions.exists()).toBe(true)
    // Stable order at every width: search, date, New event.
    const tags = Array.from(actions.element.children).map((c) => c.tagName.toLowerCase())
    expect(tags).toEqual([
      'page-header-actions-stub',
      'event-search-stub',
      'input',
      'oc-button-stub'
    ])
  })

  it('remembers hidden calendars after remounting', async () => {
    stubFetch()
    const first = await mountCalendar()
    const personal = first.findAll('.calendar-chip')[0]
    expect(personal.classes()).not.toContain('calendar-chip--hidden')
    await personal.trigger('click')
    expect(first.findAll('.calendar-chip')[0].classes()).toContain('calendar-chip--hidden')
    expect(JSON.parse(localStorage.getItem('planner.calendar.hidden.user-1') || '[]')).toEqual([
      CAL_PERSONAL
    ])
    const before = ec.created.length
    first.unmount()
    wrapper = null

    const second = await mountCalendar()
    await vi.waitFor(() => expect(ec.created.length).toBeGreaterThan(before), { timeout: 10_000 })
    expect(second.findAll('.calendar-chip')[0].classes()).toContain('calendar-chip--hidden')
    localStorage.removeItem('planner.calendar.hidden.user-1')
  })

  it('date field is a single native input with label and the current date as value', async () => {
    stubFetch()
    const view = await mountCalendar()

    // No extra decorative icons next to the input any more.
    expect(view.find('.date-nav-icon').exists()).toBe(false)
    const input = view.find('.date-nav-input')
    expect(input.exists()).toBe(true)
    expect(input.attributes('type')).toBe('date')
    expect(input.attributes('aria-label')).toBe('Go to date')
    expect((input.element as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('Calendar week lunar dates', () => {
  it('adds lunar dates to week headers only', async () => {
    stubFetch()
    const view = await mountCalendar()
    const root = view.find('.ec-calendar').element as HTMLElement
    root.innerHTML =
      '<div class="ec-col-head"><time datetime="2026-12-21">MON 21/12</time></div>' +
      '<div class="ec-col-head"><time datetime="2026-12-27">SUN 27/12</time></div>'
    const options = createdOptions() as {
      eventAllUpdated: (info: { view: { type: string } }) => void
    }
    options.eventAllUpdated({ view: { type: 'timeGridWeek' } })
    expect(
      Array.from(root.querySelectorAll('.ec-col-head time')).map((t) => t.textContent)
    ).toEqual(['MON 21/12 (13/11)', 'SUN 27/12 (19/11)'])

    options.eventAllUpdated({ view: { type: 'dayGridMonth' } })
    expect(root.querySelectorAll('.ec-lunar-date')).toHaveLength(0)
  })

  it('hides lunar dates when calendar.showLunar is off', async () => {
    setMockSettingsDocument(settingsState, { calendar: { showLunar: false } })
    stubFetch()
    const view = await mountCalendar()
    const root = view.find('.ec-calendar').element as HTMLElement
    root.innerHTML = '<div class="ec-col-head"><time datetime="2026-12-21">MON 21/12</time></div>'
    const options = createdOptions() as {
      eventAllUpdated: (info: { view: { type: string } }) => void
    }
    options.eventAllUpdated({ view: { type: 'timeGridWeek' } })
    expect(root.querySelectorAll('.ec-lunar-date')).toHaveLength(0)
    expect(root.querySelector('.ec-col-head time')?.textContent).toBe('MON 21/12')
  })
})

describe('Calendar ?open deep link', () => {
  it('?open= opens the event and jumps to its date', async () => {
    stubFetch()
    routeState.query = { open: `${CAL_PERSONAL}meeting-1.ics` }

    const view = await mountCalendar()

    const dialog = view.findComponent(EventDialogStub)
    expect(dialog.attributes('data-open')).toBe('true')
    expect(dialog.attributes('data-title')).toBe('Board meeting')
    // Jumped to the event's day.
    expect(ec.setOptions).toContainEqual(['date', '2026-06-07'])
  })

  it('ignores an open href that matches nothing', async () => {
    stubFetch()
    routeState.query = { open: `${CAL_PERSONAL}unknown.ics` }

    const view = await mountCalendar()

    expect(view.findComponent(EventDialogStub).attributes('data-open')).toBe('false')
  })
})

describe('Calendar writing paths', () => {
  it('refreshes the reminder engine after a saved event', async () => {
    const calls = stubFetch()
    const view = await mountCalendar()

    // Create an event through the dialog's save event.
    const dialog = view.findComponent(EventDialogStub)
    dialog.vm.$emit('save', {
      title: 'New meeting',
      start: '2026-06-07 09:00',
      end: '2026-06-07 09:30',
      isAllDay: false,
      reminders: [],
      calendarUrl: CAL_PERSONAL
    })

    await vi.waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true), {
      timeout: 10_000
    })
    await vi.waitFor(() => expect(refreshReminders).toHaveBeenCalled(), { timeout: 10_000 })
  })

  it('duplicates an event as a new resource and closes the dialog', async () => {
    const calls = stubFetch()
    routeState.query = { open: `${CAL_PERSONAL}meeting-1.ics` }
    const view = await mountCalendar()

    view.findComponent(EventDialogStub).vm.$emit('duplicate', {
      title: 'Board meeting',
      start: '2026-06-07',
      end: '2026-06-08',
      isAllDay: true,
      reminders: [],
      calendarUrl: CAL_PERSONAL
    })

    await vi.waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true), {
      timeout: 10_000
    })
    const put = calls.find((call) => call.method === 'PUT')!
    expect(put.url.startsWith(CAL_PERSONAL)).toBe(true)
    expect(put.url.endsWith('meeting-1.ics')).toBe(false)
    expect(put.body).toContain('SUMMARY:Board meeting')
    expect(put.body).not.toContain('UID:meeting-1')
    expect(put.body).not.toContain('RRULE')
    await vi.waitFor(
      () => expect(view.findComponent(EventDialogStub).attributes('data-open')).toBe('false'),
      { timeout: 10_000 }
    )
  })
})

describe('Calendar connection gate', () => {
  it('wraps the view content in ConnectionGate', async () => {
    stubFetch()
    const view = await mountCalendar()

    // The gate renders its slot while the probe is ok — the toolbar is visible.
    expect(view.find('.toolbar').exists()).toBe(true)
  })

  it('shows the setup state instead of the calendar when the DAV backend is missing', async () => {
    probe.outcome.value = 'not-configured'
    stubFetch()
    wrapper = mount(CalendarView, {
      global: {
        stubs: {
          EventDialog: EventDialogStub,
          EventSearch: true,
          MoveConfirmDialog: true,
          RecurrenceScopeDialog: true,
          StackPopover: true,
          PageHeaderActions: true,
          'oc-icon': true,
          'oc-button': true,
          'oc-spinner': true
        }
      }
    })
    await vi.waitFor(() => expect(wrapper!.text()).toContain('is not set up yet'), {
      timeout: 10_000
    })
    expect(wrapper.find('.toolbar').exists()).toBe(false)
  })
})

describe('Calendar teardown', () => {
  it('destroys the grid on unmount', async () => {
    stubFetch()
    await mountCalendar()
    wrapper!.unmount()
    wrapper = null

    expect(ec.destroyed).toBe(1)
  })
})
