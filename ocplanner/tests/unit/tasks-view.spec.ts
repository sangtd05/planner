// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => ({ accessToken: 'test-token' }),
  useRoute: () => ({ value: { path: '/planner/tasks', query: {}, hash: '' } }),
  useRouter: () => ({ push: (): undefined => undefined }),
  useMessages: () => ({ showMessage: vi.fn(), showErrorMessage: vi.fn() }),
  useModals: () => ({ dispatchModal: vi.fn() }),
  useAbility: () => ({ can: () => false })
}))

vi.mock('vue3-gettext', () => ({
  useGettext: () => ({ $gettext: (message: string) => message })
}))

vi.mock('../../src/composables/useConnectionProbe', async () => {
  const { ref } = await import('vue')
  return {
    useConnectionProbe: () => ({
      outcome: ref('ok'),
      probing: ref(false),
      lastResult: ref(null),
      retest: async (): Promise<void> => undefined
    }),
    probeOutcomeForStatus: () => 'ok'
  }
})

import { resetJmapClient } from '../../src/jmap/client'
import TasksView from '../../src/views/Tasks.vue'

const NOW = new Date('2026-06-01T10:00:00Z')

const CALENDAR = { id: 'cal1', name: 'Tasks', color: '#FF0000FF', isDefault: true, sortOrder: 1 }

function taskObject(id: string, uid: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    '@type': 'Task',
    id,
    uid,
    title,
    calendarIds: { cal1: true },
    progress: 'needs-action',
    priority: 0,
    showWithoutTime: true,
    keywords: {},
    ...extra
  }
}

const TASKS: Record<string, Record<string, unknown>> = {
  e1: taskObject('e1', 'overdue-1', 'Ship the overdue report', {
    due: '2020-01-01T00:00:00',
    description: 'Line one of the description\nLine two with a longer note'
  }),
  e2: taskObject('e2', 'undated-1', 'Someday maybe'),
  e3: taskObject('e3', 'done-1', 'Already finished', {
    due: '2020-01-02T00:00:00',
    progress: 'completed'
  })
}

interface Recorded {
  method: string
  args: Record<string, unknown>
}

function stubJmap() {
  const calls: Recorded[] = []
  const fullGetIds: string[][] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init: any = {}) => {
      const url = String(input)
      const respond = (payload: unknown, status = 200) => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(payload),
        json: async () => payload,
        headers: new Headers({ 'Content-Type': 'application/json' })
      })
      if (url.endsWith('/jmap/session')) {
        return respond({
          capabilities: {
            'urn:ietf:params:jmap:core': { maxObjectsInGet: 500 },
            'urn:ietf:params:jmap:calendars': {},
            'urn:ietf:params:jmap:contacts': {},
            'urn:ietf:params:jmap:metadata': {}
          },
          accounts: {
            b: {
              name: 'admin',
              isPersonal: true,
              isReadOnly: false,
              accountCapabilities: {
                'urn:ietf:params:jmap:calendars': {},
                'urn:ietf:params:jmap:contacts': {}
              }
            }
          },
          primaryAccounts: {
            'urn:ietf:params:jmap:calendars': 'b',
            'urn:ietf:params:jmap:contacts': 'b'
          },
          username: 'admin',
          state: 'state-1'
        })
      }
      const body = JSON.parse(String(init.body || '{}')) as {
        methodCalls: Array<[string, Record<string, unknown>, string]>
      }
      const responses = body.methodCalls.map(([method, args, callId]): [string, Record<string, unknown>, string] => {
        calls.push({ method, args })
        if (method === 'Calendar/get') {
          return [method, { accountId: 'b', list: [CALENDAR], state: 's1' }, callId]
        }
        if (method === 'CalendarEvent/query') {
          return [
            method,
            { accountId: 'b', ids: Object.keys(TASKS), total: Object.keys(TASKS).length },
            callId
          ]
        }
        if (method === 'CalendarEvent/get') {
          const ids = Array.isArray(args.ids) ? (args.ids as string[]) : []
          const properties = args.properties as string[] | undefined
          const minimal = properties && properties.length <= 3
          if (!minimal) fullGetIds.push(ids)
          const list = ids
            .map((id) => TASKS[id])
            .filter(Boolean)
            .map((task) =>
              minimal
                ? { id: task.id, '@type': task['@type'], progress: task.progress }
                : { ...task }
            )
          return [method, { accountId: 'b', list, state: 's1' }, callId]
        }
        if (method === 'CalendarEvent/set') {
          const update = (args.update || {}) as Record<string, Record<string, unknown>>
          for (const [id, patch] of Object.entries(update)) {
            if (TASKS[id]) TASKS[id] = { ...TASKS[id], ...patch }
          }
          return [
            method,
            {
              accountId: 'b',
              updated: Object.fromEntries(Object.keys(update).map((id): [string, null] => [id, null])),
              destroyed: Array.isArray(args.destroy) ? args.destroy : []
            },
            callId
          ]
        }
        return [method, { accountId: 'b' }, callId]
      })
      return respond({ methodResponses: responses })
    })
  )
  return { calls, fullGetIds }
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

let wrapper: VueWrapper | null = null

async function mountLoaded(): Promise<VueWrapper> {
  wrapper = mountView()
  await vi.waitFor(() => expect(wrapper!.findAll('.task-row')).toHaveLength(2), {
    timeout: 10_000,
    interval: 10
  })
  return wrapper
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  window.localStorage.clear()
  resetJmapClient()
  TASKS.e1 = taskObject('e1', 'overdue-1', 'Ship the overdue report', {
    due: '2020-01-01T00:00:00',
    description: 'Line one of the description\nLine two with a longer note'
  })
  TASKS.e2 = taskObject('e2', 'undated-1', 'Someday maybe')
  TASKS.e3 = taskObject('e3', 'done-1', 'Already finished', {
    due: '2020-01-02T00:00:00',
    progress: 'completed'
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.useRealTimers()
  resetJmapClient()
})

describe('Tasks view', () => {
  it('lists only open tasks and never full-fetches completed ones', async () => {
    const server = stubJmap()
    const view = await mountLoaded()

    const groups = view.findAll('.task-group')
    expect(groups).toHaveLength(1)
    expect(groups[0].text()).toContain('Tasks')
    expect(view.findAll('.task-title').map((t) => t.text())).toEqual([
      'Ship the overdue report',
      'Someday maybe'
    ])
    expect(server.fullGetIds.flat()).toEqual(['e1', 'e2'])
    expect(server.fullGetIds.flat()).not.toContain('e3')
  })

  it('marks overdue open tasks', async () => {
    stubJmap()
    const view = await mountLoaded()
    expect(view.find('.task-due').classes()).toContain('is-overdue')
  })

  it('completes a task through CalendarEvent/set and removes it from the list', async () => {
    const server = stubJmap()
    const view = await mountLoaded()

    await view.find('.task-checkbox').trigger('change')
    await vi.waitFor(() =>
      expect(server.calls.some((call) => call.method === 'CalendarEvent/set')).toBe(true)
    )
    const setCall = server.calls.find((call) => call.method === 'CalendarEvent/set')!
    const update = setCall.args.update as Record<string, Record<string, unknown>>
    expect(update.e1.progress).toBe('completed')
    await vi.waitFor(() => expect(view.findAll('.task-row')).toHaveLength(1))
  })

  it('shows the Done column collapsed in Kanban view', async () => {
    stubJmap()
    const view = await mountLoaded()

    const kanbanButton = view.findAll('.view-switch button').find((btn) => btn.text() === 'Kanban')
    await kanbanButton!.trigger('click')
    await flushPromises()

    const columns = view.findAll('.kanban-column')
    expect(columns).toHaveLength(4)
    const done = columns.find((col) => col.attributes('data-status') === 'COMPLETED')!
    expect(done.classes()).toContain('kanban-column--collapsed')
    expect(done.find('.kanban-add').exists()).toBe(false)
    expect(done.find('.kanban-column-title').text()).toBe('Completed')
  })

  it('drops a task onto the collapsed Done column and completes it', async () => {
    const server = stubJmap()
    const view = await mountLoaded()
    const kanbanButton = view.findAll('.view-switch button').find((btn) => btn.text() === 'Kanban')
    await kanbanButton!.trigger('click')
    await flushPromises()

    const card = view.find('.kanban-card')
    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      data: {} as Record<string, string>,
      setData(type: string, value: string) {
        this.data[type] = value
      },
      getData(type: string) {
        return this.data[type] || ''
      }
    }
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer })
    card.element.dispatchEvent(dragStart)

    const done = view
      .findAll('.kanban-column')
      .find((col) => col.attributes('data-status') === 'COMPLETED')!
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })
    done.element.dispatchEvent(drop)

    await vi.waitFor(() =>
      expect(server.calls.some((call) => call.method === 'CalendarEvent/set')).toBe(true)
    )
    const update = server.calls.find((call) => call.method === 'CalendarEvent/set')!.args
      .update as Record<string, Record<string, unknown>>
    expect(update.e1.progress).toBe('completed')
  })
})
