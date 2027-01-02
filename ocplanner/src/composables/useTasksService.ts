import { computed, ref, type Ref } from 'vue'
import { jmapAccountId, jmapCall } from '../jmap/client'
import { jmapGetObjects, jmapQueryIds } from '../jmap/query'
import {
  CALENDAR_EVENT_PROPERTIES,
  jscalendarToTask,
  taskToJscalCreate,
  taskToJscalPatch
} from '../jmap/jscalendar'
import { cacheRead, cacheRemove, cacheWrite } from './offlineCache'
import { DEFAULT_CALENDAR_COLOR } from './colorUtils'
import { useCalendarService } from './useCalendarService'
import { formatDateTime } from '../ics/datetime'
import type { CalendarCollection, Task, TaskStatus } from '../types'

export {
  buildTaskQueryBody,
  buildTodoIcs,
  filterTasks,
  isTaskDone,
  parseVtodoToTask,
  patchTodoIcs,
  setTodoCompletedIcs,
  setTodoStatusIcs,
  sortTasks,
  supportsTasks,
  TASK_STATUSES
} from '../ics/vtodo'
export type { TaskFilter } from '../ics/vtodo'

export const TASKS_PAGE_SIZE = 25

const TASKS_CACHE_NAME = 'tasks.v3'
const LEGACY_TASKS_CACHE_NAME = 'tasks.v2'

export function useTasksService() {
  const calendars: Ref<CalendarCollection[]> = ref([])
  const tasks: Ref<Task[]> = ref([])
  const error: Ref<string | null> = ref(null)
  const { fetchCalendars: fetchCalendarCollections } = useCalendarService()

  interface TasksCache {
    calendars: CalendarCollection[]
    tasks: Task[]
  }

  const cached = cacheRead<TasksCache>(TASKS_CACHE_NAME)
  if (cached) {
    if (Array.isArray(cached.calendars)) calendars.value = cached.calendars
    if (Array.isArray(cached.tasks)) {
      tasks.value = cached.tasks.filter((task) => task.status !== 'COMPLETED')
    }
  }
  if (import.meta.env.MODE !== 'test') cacheRemove(LEGACY_TASKS_CACHE_NAME)
  const hydratedFromCache = ref(calendars.value.length > 0)

  function persistCache(): void {
    cacheWrite<TasksCache>(TASKS_CACHE_NAME, {
      calendars: calendars.value,
      tasks: tasks.value
    })
  }

  const inFlight = ref(0)
  const loading = computed(() => inFlight.value > 0)

  function beginOperation(): void {
    if (inFlight.value === 0) error.value = null
    inFlight.value++
  }

  function endOperation(): void {
    if (inFlight.value > 0) inFlight.value--
  }

  async function fetchCalendars(): Promise<CalendarCollection[]> {
    beginOperation()
    try {
      const cals = await fetchCalendarCollections({ autoCreate: false })
      const found: CalendarCollection[] = cals.map((cal) => ({
        ...cal,
        color: cal.color || DEFAULT_CALENDAR_COLOR
      }))
      calendars.value = found
      persistCache()
      return found
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] task calendar discovery failed:', err)
      return []
    } finally {
      endOperation()
    }
  }

  let fetchesInFlight = 0
  const writesDuringFetch = new Map<string, Task | null>()

  function recordLocalWrite(id: string, task: Task | null): void {
    if (fetchesInFlight > 0) writesDuringFetch.set(id, task)
  }

  function applyLocalWrites(parsed: Task[]): Task[] {
    if (writesDuringFetch.size === 0) return parsed
    const result = parsed.filter((task) => !writesDuringFetch.has(task.id))
    for (const task of writesDuringFetch.values()) if (task) result.push(task)
    return result
  }

  async function fetchTasks(): Promise<Task[]> {
    beginOperation()
    fetchesInFlight++
    try {
      await fetchCalendars()
      const ids = await jmapQueryIds('CalendarEvent/query', {})
      if (ids.length === 0) {
        tasks.value = applyLocalWrites([])
        persistCache()
        return tasks.value
      }
      const meta = await jmapGetObjects('CalendarEvent/get', ids, ['id', '@type', 'progress'])
      const openIds: string[] = []
      for (const obj of meta) {
        if (obj['@type'] !== 'Task') continue
        if (String(obj.progress || 'needs-action') === 'completed') continue
        if (typeof obj.id === 'string' && obj.id) openIds.push(obj.id)
      }
      const objects = await jmapGetObjects('CalendarEvent/get', openIds, CALENDAR_EVENT_PROPERTIES)
      const parsed: Task[] = []
      for (const obj of objects) {
        if (obj['@type'] !== 'Task') continue
        const task = jscalendarToTask(obj, calendars.value[0]?.url || '')
        if (task.status === 'COMPLETED') continue
        parsed.push(task)
      }
      tasks.value = applyLocalWrites(parsed)
      persistCache()
      return tasks.value
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] fetchTasks error:', err)
      return []
    } finally {
      fetchesInFlight--
      if (fetchesInFlight === 0) writesDuringFetch.clear()
      endOperation()
    }
  }

  function nowLocalStamp(): string {
    return formatDateTime(new Date())
  }

  async function createTask(
    calendarId: string,
    task: Omit<Task, 'calendarId'>
  ): Promise<Task | null> {
    try {
      const accountId = await jmapAccountId()
      const object = taskToJscalCreate({ ...task, calendarId })
      const response = await jmapCall('CalendarEvent/set', {
        accountId,
        create: { c: object }
      })
      const created = response.created as Record<string, Record<string, unknown>> | undefined
      if (!created?.c?.id) {
        const notCreated = response.notCreated as Record<string, Record<string, unknown>> | undefined
        const fail = notCreated?.c
        throw new Error(String(fail?.description || fail?.type || 'Create task failed'))
      }
      const jmapId = String(created.c.id)
      const createdTask: Task = {
        ...task,
        calendarId,
        href: jmapId,
        jmapId
      }
      tasks.value.push(createdTask)
      recordLocalWrite(createdTask.id, createdTask)
      persistCache()
      return createdTask
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] createTask error:', err)
      return null
    }
  }

  async function updateTask(task: Task): Promise<boolean> {
    try {
      const targetId = task.jmapId || task.href
      if (!targetId) throw new Error('Task has no JMAP id')
      const previous = tasks.value.find((entry) => entry.id === task.id)
      const accountId = await jmapAccountId()
      const patch = taskToJscalPatch(task, previous)
      const response = await jmapCall('CalendarEvent/set', {
        accountId,
        update: { [targetId]: patch }
      })
      const updated = response.updated as Record<string, unknown> | undefined
      if (!updated || !(targetId in updated)) {
        const notUpdated = response.notUpdated as Record<string, Record<string, unknown>> | undefined
        const fail = notUpdated?.[targetId]
        throw new Error(String(fail?.description || fail?.type || 'Update task failed'))
      }
      if (task.status === 'COMPLETED') {
        tasks.value = tasks.value.filter((entry) => entry.id !== task.id)
        recordLocalWrite(task.id, null)
      } else {
        const next: Task = { ...task, href: targetId, jmapId: targetId }
        const idx = tasks.value.findIndex((entry) => entry.id === task.id)
        if (idx !== -1) tasks.value[idx] = next
        recordLocalWrite(task.id, next)
      }
      persistCache()
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] updateTask error:', err)
      return false
    }
  }

  function setTaskStatus(task: Task, status: TaskStatus): Promise<boolean> {
    const updated: Task = {
      ...task,
      status,
      completed: status === 'COMPLETED' ? nowLocalStamp() : undefined,
      percentComplete: status === 'COMPLETED' ? 100 : status === 'IN-PROCESS' ? 50 : 0
    }
    return updateTask(updated)
  }

  function setTaskCompleted(task: Task, completed: boolean): Promise<boolean> {
    return setTaskStatus(task, completed ? 'COMPLETED' : 'NEEDS-ACTION')
  }

  async function deleteTask(task: Task): Promise<boolean> {
    try {
      const targetId = task.jmapId || task.href
      if (!targetId) throw new Error('Task has no JMAP id')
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
          throw new Error(String(fail.description || fail.type || 'Delete task failed'))
        }
      }
      tasks.value = tasks.value.filter((entry) => entry.id !== task.id)
      recordLocalWrite(task.id, null)
      persistCache()
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] deleteTask error:', err)
      return false
    }
  }

  return {
    calendars,
    tasks,
    hydratedFromCache,
    loading,
    error,
    fetchCalendars,
    fetchTasks,
    createTask,
    updateTask,
    setTaskStatus,
    setTaskCompleted,
    deleteTask
  }
}
