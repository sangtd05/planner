// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'

const messages: string[] = []
const modals: Array<{ title: string; message?: string; onConfirm?: () => Promise<void> }> = []

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => ({ accessToken: 'test-token' }),
  useRoute: () => ({ value: { path: '/planner/tasks', query: {}, hash: '' } }),
  useRouter: () => ({ push: (): undefined => undefined }),
  useMessages: () => ({
    showMessage: ({ title }: { title: string }) => messages.push(title),
    showErrorMessage: ({ title }: { title: string }) => messages.push(title)
  }),
  useModals: () => ({
    dispatchModal: (modal: { title: string; onConfirm?: () => Promise<void> }) => modals.push(modal)
  })
}))

vi.mock('vue3-gettext', () => ({
  useGettext: () => ({ $gettext: (message: string) => message })
}))

// The view is wrapped in ConnectionGate; this spec is about the task list, so the
// probe reports a healthy backend (the gate has its own specs).
vi.mock('../../src/composables/useConnectionProbe', async () => {
  const { ref } = await import('vue')
  const outcome = ref('ok')
  return {
    useConnectionProbe: () => ({
      outcome,
      probing: ref(false),
      lastResult: ref(null),
      retest: async (): Promise<void> => undefined
    }),
    probeOutcomeForStatus: () => 'ok'
  }
})

import { resetDAVClient } from '../../src/composables/useDAVClient'
import TasksView from '../../src/views/Tasks.vue'

const ORIGIN = 'http://localhost:3000'
const CAL_TASKS = `${ORIGIN}/dav/cal/user-1/tasks/`

/** Pinned "now": the overdue fixture is dated 2020-01-01, so it must stay in the past. */
const NOW = new Date('2026-06-01T10:00:00Z')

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

const calendarsXml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>${CAL_TASKS}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:displayname>Tasks</d:displayname>
        <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
        <c:calendar-color>#FF0000FF</c:calendar-color>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`

function vtodo(uid: string, summary: string, extra: string[] = []): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    'DTSTAMP:20260101T080000Z',
    `SUMMARY:${summary}`,
    ...extra,
    'END:VTODO',
    'END:VCALENDAR'
  ].join('\r\n')
}

const OVERDUE_ICS = vtodo('overdue-1', 'Ship the overdue report', [
  'DUE;VALUE=DATE:20200101',
  'DESCRIPTION:Line one of the description\\nLine two with a longer note about the overdue report'
])
const UNDATED_ICS = vtodo('undated-1', 'Someday maybe')
const DONE_ICS = vtodo('done-1', 'Already finished', [
  'DUE;VALUE=DATE:20200102',
  'STATUS:COMPLETED',
  'PERCENT-COMPLETE:100'
])

const reportXml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
${[
  { uid: 'overdue-1', etag: '"e1"', data: OVERDUE_ICS },
  { uid: 'undated-1', etag: '"e2"', data: UNDATED_ICS },
  { uid: 'done-1', etag: '"e3"', data: DONE_ICS }
]
  .map(
    (r) => `  <d:response>
    <d:href>${CAL_TASKS}${r.uid}.ics</d:href>
    <d:propstat>
      <d:prop><d:getetag>${r.etag}</d:getetag><c:calendar-data>${r.data}</c:calendar-data></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>`
  )
  .join('\n')}
</d:multistatus>`

interface Call {
  url: string
  method: string
  headers: Headers
  body: string
}

function stubFetch(taskPageHandler?: (url: string) => unknown) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init: any = {}) => {
      const method = String(init.method || 'GET')
      const body = String(init.body ?? '')
      calls.push({ url: String(url), method, headers: new Headers(init.headers), body })

      const respond = (status: number, text = '', headers: Record<string, string> = {}) => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => text,
        headers: new Headers(headers)
      })

      if (method === 'PROPFIND') {
        return respond(207, body.includes('current-user-principal') ? principalXml : calendarsXml)
      }
      if (String(url).includes('/_tasks/query')) {
        if (!taskPageHandler) return respond(404)
        const payload = taskPageHandler(String(url))
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(payload),
          json: async () => payload,
          headers: new Headers({ 'Content-Type': 'application/json' })
        }
      }
      if (method === 'REPORT') return respond(207, reportXml)
      if (method === 'PUT') {
        // Status/ETag only — the view re-parses its own document on the next load.
        return respond(201, '', { ETag: '"etag-new"' })
      }
      if (method === 'DELETE') return respond(204)
      return respond(404)
    })
  )
  return calls
}

function mountView(): VueWrapper {
  return mount(TasksView, {
    global: {
      mocks: { $gettext: (message: string) => message },
      stubs: {
        teleport: true,
        'oc-icon': true,
        'oc-spinner': true,
        'oc-button': true,
        'oc-text-input': defineComponent({
          name: 'OcTextInput',
          props: { modelValue: { type: String, default: '' } },
          emits: ['update:modelValue'],
          setup(props, { emit }) {
            return () =>
              h('input', {
                type: 'text',
                class: 'oc-text-input-stub',
                value: props.modelValue,
                onInput: (e: Event) =>
                  emit('update:modelValue', (e.target as HTMLInputElement).value)
              })
          }
        }),
        'oc-textarea': true
      }
    }
  })
}

/**
 * Wait until the page has actually finished loading instead of counting ticks.
 *
 * The load is `PROPFIND → PROPFIND → REPORT → ical.js dynamic import()`, so the
 * number of microtask turns is not fixed — and the dynamic import resolves on a
 * later macrotask, which is why a fixed number of `flushPromises()` is flaky on a
 * loaded machine. `vi.waitFor` polls the rendered output with real timers.
 */
async function waitForRows(target: VueWrapper, count: number): Promise<void> {
  await vi.waitFor(
    () => {
      expect(target.findAll('.task-row')).toHaveLength(count)
    },
    { timeout: 10_000, interval: 10 }
  )
}

let wrapper: VueWrapper | null = null

/** Mount and wait for the default "Open" view to be rendered (2 fixture tasks). */
async function mountLoaded(): Promise<VueWrapper> {
  wrapper = mountView()
  await waitForRows(wrapper, 2)
  return wrapper
}

beforeEach(() => {
  // Date-only mock (no fake timers, so `vi.waitFor` keeps using real timers).
  vi.setSystemTime(NOW)
  window.localStorage.clear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.useRealTimers() // restores the real Date
  resetDAVClient()
  messages.length = 0
  modals.length = 0
})

describe('Tasks view', () => {
  it('groups the open tasks by calendar, sorted by due date', async () => {
    stubFetch()
    const view = await mountLoaded()

    const groups = view.findAll('.task-group')
    expect(groups).toHaveLength(1)
    expect(groups[0].text()).toContain('Tasks')

    // The completed task is hidden by the default "Open" filter; undated last.
    expect(view.findAll('.task-title').map((t) => t.text())).toEqual([
      'Ship the overdue report',
      'Someday maybe'
    ])
  })

  it('marks overdue open tasks', async () => {
    stubFetch()
    const view = await mountLoaded()

    const badges = view.findAll('.task-badge--overdue')
    expect(badges).toHaveLength(1)
    expect(badges[0].text()).toBe('Overdue')
    expect(view.findAll('.task-due.is-overdue')).toHaveLength(1)
  })

  it('filters to completed tasks', async () => {
    stubFetch()
    const view = await mountLoaded()

    const completedChip = view.findAll('.filter-chip').find((chip) => chip.text() === 'Completed')!
    await completedChip.trigger('click')

    await vi.waitFor(() => expect(view.findAll('.task-row')).toHaveLength(1), { timeout: 10_000 })
    const rows = view.findAll('.task-row')
    expect(rows[0].find('.task-title').text()).toBe('Already finished')
    expect(rows[0].classes()).toContain('is-completed')
  })

  it('has no quick-add row: new tasks come from the New task button', async () => {
    stubFetch()
    const view = await mountLoaded()

    expect(view.find('form.quick-add').exists()).toBe(false)
    expect(view.find('#quick-add-input').exists()).toBe(false)
    // The Open/Completed/All switch is its own toolbar item (second row, left),
    // not part of the button group on the right.
    expect(view.find('.toolbar > .toolbar-filter .filter-group').exists()).toBe(true)
    expect(view.find('.toolbar-actions .filter-group').exists()).toBe(false)
  })

  it('completes a task from its checkbox', async () => {
    const calls = stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-checkbox')[0].trigger('change')

    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1), {
      timeout: 10_000
    })

    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.headers.get('If-Match')).toBe('"e1"')
    expect(put.body).toContain('STATUS:COMPLETED')
    expect(put.body).toContain('PERCENT-COMPLETE:100')
  })

  it('opens an accessible edit dialog when a row is clicked', async () => {
    stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-main')[0].trigger('click')

    await vi.waitFor(() => expect(view.find('[role="dialog"]').exists()).toBe(true), {
      timeout: 10_000
    })

    const dialog = view.find('[role="dialog"]')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-labelledby')).toBe('task-dialog-title')
    expect(view.find('#task-dialog-title').text()).toBe('Edit task')
  })

  it('adds a task from a Kanban column header with that column status', async () => {
    const calls = stubFetch()
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })

    for (const column of view.findAll('.kanban-column')) {
      const add = column.find('.kanban-column-header .kanban-add')
      expect(add.exists()).toBe(true)
      expect(add.attributes('aria-label')).toBe('New task')
    }

    await view.find('.kanban-column[data-status="IN-PROCESS"] .kanban-add').trigger('click')
    await vi.waitFor(() => expect(view.find('#task-status').exists()).toBe(true), {
      timeout: 10_000
    })
    expect(view.find('#task-dialog-title').text()).toBe('New task')
    expect((view.find('#task-status').element as HTMLSelectElement).value).toBe('IN-PROCESS')

    await view.find('.oc-text-input-stub').setValue('Follow up in column')
    await view.find('form.modal-form').trigger('submit')

    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1), {
      timeout: 10_000
    })
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toContain('SUMMARY:Follow up in column')
    expect(put.body).toContain('STATUS:IN-PROCESS')
    expect(put.body).toContain('PERCENT-COMPLETE:50')
  })

  it('clears the Kanban column status for the toolbar New task button', async () => {
    stubFetch()
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })
    await view.find('.kanban-column[data-status="IN-PROCESS"] .kanban-add').trigger('click')
    await vi.waitFor(() => expect(view.find('#task-status').exists()).toBe(true), {
      timeout: 10_000
    })
    await view.find('.task-drawer-close').trigger('click')

    const toolbarNewTask = view.find('.toolbar-actions').element.firstElementChild!
    toolbarNewTask.dispatchEvent(new Event('click'))
    await vi.waitFor(() => expect(view.find('#task-status').exists()).toBe(true), {
      timeout: 10_000
    })
    expect((view.find('#task-status').element as HTMLSelectElement).value).toBe('NEEDS-ACTION')
  })

  it('asks for confirmation before deleting', async () => {
    stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-delete')[0].trigger('click')

    await vi.waitFor(() => expect(modals).toHaveLength(1), { timeout: 10_000 })

    expect(modals[0].title).toBe('Delete task')
    expect(modals[0].message).toBe('Are you sure you want to delete this task?')
  })

  it('switches to a Kanban board with the four task status columns', async () => {
    stubFetch()
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')

    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })
    expect(view.find('.filter-group').exists()).toBe(false)
    expect(view.findAll('.kanban-column-title').map((c) => c.text())).toEqual([
      'To do',
      'In progress',
      'Cancelled',
      'Completed'
    ])
    const todo = view.find('.kanban-column[data-status="NEEDS-ACTION"]')
    const done = view.find('.kanban-column[data-status="COMPLETED"]')
    expect(todo.findAll('.kanban-card')).toHaveLength(2)
    expect(done.findAll('.kanban-card')).toHaveLength(1)
    expect(done.find('.kanban-card-title').text()).toBe('Already finished')
    expect(view.find('.task-row').exists()).toBe(false)
    expect(window.localStorage.getItem('planner.tasks.viewMode')).toBe('kanban')
  })

  it('shows a description preview on Kanban cards without a status select', async () => {
    stubFetch()
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })

    expect(view.find('.kanban-status-select').exists()).toBe(false)
    const card = view
      .find('.kanban-column[data-status="NEEDS-ACTION"]')
      .findAll('.kanban-card')
      .find((c) => c.find('.kanban-card-title').text() === 'Ship the overdue report')!
    expect(card.find('.kanban-card-desc').text()).toBe(
      'Line one of the description\nLine two with a longer note about the overdue report'
    )
    await card.trigger('click')
    await vi.waitFor(() => expect(view.find('.task-drawer').exists()).toBe(true), {
      timeout: 10_000
    })
    expect(view.findComponent({ name: 'TaskDialog' }).props('task')?.title).toBe(
      'Ship the overdue report'
    )
  })

  it('moves a Kanban card by drag and drop', async () => {
    const calls = stubFetch()
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })

    const card = view
      .find('.kanban-column[data-status="NEEDS-ACTION"]')
      .findAll('.kanban-card')
      .find((c) => c.find('.kanban-card-title').text() === 'Someday maybe')!
    const transfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn(() => 'undated-1') }
    await card.trigger('dragstart', { dataTransfer: transfer })
    expect(card.classes()).toContain('is-dragging')

    const column = view.find('.kanban-column[data-status="IN-PROCESS"]')
    await column.trigger('dragenter', { dataTransfer: transfer })
    await column.trigger('dragover', { dataTransfer: transfer })
    expect(column.classes()).toContain('is-drag-over')
    await column.trigger('drop', { dataTransfer: transfer })

    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1), {
      timeout: 10_000
    })
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toContain('UID:undated-1')
    expect(put.body).toContain('STATUS:IN-PROCESS')
    expect(put.headers.get('If-Match')).toBe('"e2"')
    await vi.waitFor(() => {
      const moved = view
        .find('.kanban-column[data-status="IN-PROCESS"]')
        .findAll('.kanban-card')
        .find((c) => c.find('.kanban-card-title').text() === 'Someday maybe')!
      expect(moved.classes()).toContain('is-just-moved')
    })
  })

  it('reorders Kanban columns by dragging a column header and saves the order', async () => {
    stubFetch()
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })

    const transfer = { effectAllowed: '', setData: vi.fn(), getData: vi.fn(() => '') }
    const dragged = view.find('.kanban-column[data-status="COMPLETED"]')
    const target = view.find('.kanban-column[data-status="NEEDS-ACTION"]')
    vi.spyOn(target.element as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 200,
      top: 0,
      bottom: 400,
      width: 200,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })

    await dragged.find('.kanban-column-header').trigger('dragstart', { dataTransfer: transfer })
    expect(dragged.classes()).toContain('is-column-dragging')

    await target.trigger('dragover', { dataTransfer: transfer, clientX: 20 })
    expect(target.classes()).toContain('is-column-drop-before')
    await target.trigger('drop', { dataTransfer: transfer, clientX: 20 })
    await dragged.find('.kanban-column-header').trigger('dragend', { dataTransfer: transfer })

    expect(view.findAll('.kanban-column-title').map((c) => c.text())).toEqual([
      'Completed',
      'To do',
      'In progress',
      'Cancelled'
    ])
    expect(JSON.parse(window.localStorage.getItem('planner.tasks.columnOrder') || '[]')).toEqual([
      'COMPLETED',
      'NEEDS-ACTION',
      'IN-PROCESS',
      'CANCELLED'
    ])
  })

  it('restores a saved Kanban column order and appends missing statuses', async () => {
    stubFetch()
    window.localStorage.setItem(
      'planner.tasks.columnOrder',
      JSON.stringify(['COMPLETED', 'IN-PROCESS', 'BOGUS'])
    )
    const view = await mountLoaded()

    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(() => expect(view.findAll('.kanban-column')).toHaveLength(4), {
      timeout: 10_000
    })

    expect(view.findAll('.kanban-column-title').map((c) => c.text())).toEqual([
      'Completed',
      'In progress',
      'To do',
      'Cancelled'
    ])
  })

  it('shows 25 completed cards and loads more on demand', async () => {
    const completedIcs = (n: number): string =>
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Test//EN',
        'BEGIN:VTODO',
        `UID:completed-${n}`,
        'DTSTAMP:20260101T000000Z',
        `SUMMARY:Done task ${n}`,
        'STATUS:COMPLETED',
        'DUE;VALUE=DATE:20260101',
        'END:VTODO',
        'END:VCALENDAR'
      ].join('\r\n')
    const calls = stubFetch((url) => {
      const offset = Number(new URL(url).searchParams.get('offset') || 0)
      const total = 30
      const count = Math.min(25, total - offset)
      return {
        items: Array.from({ length: count }, (_, index) => {
          const n = offset + index + 1
          return {
            href: `/dav/cal/user-1/tasks/completed-${n}.ics`,
            calendar: '/dav/cal/user-1/tasks/',
            etag: `"etag-c${n}"`,
            ics: completedIcs(n)
          }
        }),
        total,
        hasMore: offset + count < total
      }
    })
    const view = await mountLoaded()
    const kanbanButton = view
      .findAll('.view-switch .filter-chip')
      .find((b) => b.text() === 'Kanban')!
    await kanbanButton.trigger('click')
    await vi.waitFor(
      () =>
        expect(view.findAll('.kanban-column[data-status="COMPLETED"] .kanban-card')).toHaveLength(
          25
        ),
      { timeout: 10_000 }
    )
    const loadMore = view.find('.kanban-load-more')
    expect(loadMore.exists()).toBe(true)

    await loadMore.find('oc-button-stub').trigger('click')

    await vi.waitFor(
      () =>
        expect(view.findAll('.kanban-column[data-status="COMPLETED"] .kanban-card')).toHaveLength(
          30
        ),
      { timeout: 10_000 }
    )
    expect(view.find('.kanban-load-more').exists()).toBe(false)
    expect(
      calls.some((c) => c.url.includes('/_tasks/query?status=COMPLETED&limit=25&offset=25'))
    ).toBe(true)
  })

  it('highlights links inline in the description and opens them with Ctrl-click', async () => {
    stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-main')[0].trigger('click')
    await vi.waitFor(() => expect(view.find('.task-description-field').exists()).toBe(true), {
      timeout: 10_000
    })
    expect(view.find('.task-description-links').exists()).toBe(false)
    const field = view.find('.task-description-field')
    ;(field.element as HTMLElement).textContent = 'xem https://example.com/a xong'
    await field.trigger('input')
    await vi.waitFor(() => expect(view.find('.task-description-link').exists()).toBe(true))

    const link = view.find('.task-description-link')
    expect(link.text()).toBe('https://example.com/a')
    expect(link.attributes('data-href')).toBe('https://example.com/a')
    expect(field.text()).toBe('xem https://example.com/a xong')

    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    await link.trigger('click')
    expect(open).not.toHaveBeenCalled()
    await link.trigger('click', { ctrlKey: true })
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('changes task status from the edit panel', async () => {
    const calls = stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-main')[0].trigger('click')
    await vi.waitFor(() => expect(view.find('#task-status').exists()).toBe(true), {
      timeout: 10_000
    })
    const statusSelect = view.find('#task-status')
    expect((statusSelect.element as HTMLSelectElement).value).toBe('NEEDS-ACTION')
    await statusSelect.setValue('IN-PROCESS')
    await view.find('form.modal-form').trigger('submit')

    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1), {
      timeout: 10_000
    })
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toContain('STATUS:IN-PROCESS')
    expect(put.body).toContain('SUMMARY:Ship the overdue report')
  })

  it('saves and closes the task panel when clicking the backdrop', async () => {
    const calls = stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-main')[0].trigger('click')
    await vi.waitFor(() => expect(view.find('#task-status').exists()).toBe(true), {
      timeout: 10_000
    })
    await view.find('#task-status').setValue('IN-PROCESS')
    await view.find('.modal-overlay').trigger('click')

    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1), {
      timeout: 10_000
    })
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toContain('STATUS:IN-PROCESS')
    await vi.waitFor(() => expect(view.find('.modal-overlay').exists()).toBe(false), {
      timeout: 10_000
    })
  })

  it('closes an unchanged task panel without saving', async () => {
    const calls = stubFetch()
    const view = await mountLoaded()

    await view.findAll('.task-main')[0].trigger('click')
    await vi.waitFor(() => expect(view.find('#task-status').exists()).toBe(true), {
      timeout: 10_000
    })
    await view.find('.modal-overlay').trigger('click')

    await vi.waitFor(() => expect(view.find('.modal-overlay').exists()).toBe(false), {
      timeout: 10_000
    })
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
  })
})
