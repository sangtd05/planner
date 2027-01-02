<template>
  <main class="tasks-page">
    <ConnectionGate>
      <div class="toolbar">
        <div class="page-title-row">
          <h1 class="page-title">{{ $gettext('Tasks') }}</h1>
          <PageHeaderActions />
        </div>

        <div class="toolbar-actions">
          <oc-button
            appearance="filled"
            :disabled="calendars.length === 0"
            @click="openCreateDialog()"
          >
            <oc-icon name="add" size="small" />
            <span>{{ $gettext('New task') }}</span>
          </oc-button>
        </div>

        <div class="toolbar-filter">
          <div
            v-if="viewMode === 'list'"
            class="filter-group"
            role="group"
            :aria-label="$gettext('Filter')"
          >
            <button
              v-for="option in filterOptions"
              :key="option.value"
              type="button"
              class="filter-chip"
              :class="{ 'filter-chip--active': filter === option.value }"
              :aria-pressed="filter === option.value"
              @click="filter = option.value"
            >
              {{ option.label }}
            </button>
          </div>
          <div class="view-switch" role="group" :aria-label="$gettext('View')">
            <button
              type="button"
              class="filter-chip"
              :class="{ 'filter-chip--active': viewMode === 'list' }"
              :aria-pressed="viewMode === 'list'"
              @click="setViewMode('list')"
            >
              {{ $gettext('List') }}
            </button>
            <button
              type="button"
              class="filter-chip"
              :class="{ 'filter-chip--active': viewMode === 'kanban' }"
              :aria-pressed="viewMode === 'kanban'"
              @click="setViewMode('kanban')"
            >
              {{ $gettext('Kanban') }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="!initialized && loading" class="empty-state">
        <oc-spinner size="medium" />
        <span>{{ $gettext('Loading tasks...') }}</span>
      </div>

      <div v-else-if="!initialized && errorMessage" class="error-banner">
        <oc-icon name="warning" size="small" fill-type="fill" />
        <div>
          <p class="error-text">{{ errorMessage }}</p>
          <p class="error-hint">
            {{ $gettext('Check that the calendar server is running.') }}
          </p>
        </div>
      </div>

      <div v-else class="task-scroll" :class="{ 'task-scroll--kanban': viewMode === 'kanban' }">
        <div v-if="errorMessage" class="error-banner">
          <oc-icon name="warning" size="small" fill-type="fill" />
          <p class="error-text">{{ errorMessage }}</p>
        </div>

        <div v-if="calendars.length === 0" class="empty-state">
          <oc-icon name="task" size="xlarge" />
          <span>{{ $gettext('No calendar accepts tasks.') }}</span>
        </div>

        <template v-else-if="viewMode === 'list'">
          <div v-if="visibleTasks.length === 0" class="empty-state">
            <oc-icon name="task" size="xlarge" />
            <span>{{ $gettext('No open tasks.') }}</span>
          </div>

          <template v-else>
            <section v-for="group in groups" :key="group.url" class="task-group">
              <h2 class="task-group-title">
                <span
                  class="task-group-dot"
                  :style="{ backgroundColor: group.color }"
                  aria-hidden="true"
                />
                <span>{{ group.name }}</span>
                <span class="task-group-count">{{ group.tasks.length }}</span>
              </h2>

              <ul class="task-list">
                <li
                  v-for="task in group.tasks"
                  :key="task.id"
                  class="task-row"
                  :class="{ 'is-completed': isDone(task) }"
                >
                  <input
                    type="checkbox"
                    class="task-checkbox"
                    :checked="isCompleted(task)"
                    :aria-label="
                      isCompleted(task) ? $gettext('Reopen task') : $gettext('Complete task')
                    "
                    @change="toggleComplete(task)"
                  />
                  <button type="button" class="task-main" @click="openEditDialog(task)">
                    <span class="task-title">{{ task.title }}</span>
                    <span class="task-meta">
                      <span
                        v-if="task.due"
                        class="task-due"
                        :class="{ 'is-overdue': isOverdue(task) }"
                      >
                        <oc-icon name="calendar-event" size="small" />
                        <span>{{ formatDue(task.due) }}</span>
                      </span>
                      <span v-if="isOverdue(task)" class="task-badge task-badge--overdue">
                        {{ $gettext('Overdue') }}
                      </span>
                      <span v-if="task.priority" class="task-badge">
                        {{ priorityLabel(task.priority) }}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="task-delete"
                    :aria-label="$gettext('Delete task')"
                    :title="$gettext('Delete task')"
                    @click.stop="confirmDelete(task)"
                  >
                    <oc-icon name="delete-bin" size="small" />
                  </button>
                </li>
              </ul>
            </section>

          </template>
        </template>

        <div v-else class="kanban-board" :aria-label="$gettext('Kanban')">
          <section
            v-for="column in kanbanColumns"
            :key="column.status"
            class="kanban-column"
            :class="{
              'kanban-column--collapsed': column.status === 'COMPLETED',
              'is-column-dragging': draggingColumn === column.status,
              'is-column-drop-before':
                columnDrop?.status === column.status && columnDrop.position === 'before',
              'is-column-drop-after':
                columnDrop?.status === column.status && columnDrop.position === 'after'
            }"
            :data-status="column.status"
            @dragenter.prevent="onColumnDragEnter($event)"
            @dragover.prevent="onDragOver($event)"
            @dragleave="onColumnDragLeave($event)"
            @drop.prevent="onDrop(column.status, $event)"
          >
            <header
              class="kanban-column-header"
              draggable="true"
              :title="$gettext('Drag to reorder column')"
              @dragstart="onColumnDragStart(column.status, $event)"
              @dragend="onColumnDragEnd"
            >
              <span class="kanban-column-title">{{ column.label }}</span>
              <span class="task-group-count">{{ column.tasks.length }}</span>
              <button
                v-if="column.status !== 'COMPLETED'"
                type="button"
                class="kanban-add"
                :aria-label="$gettext('New task')"
                :title="$gettext('New task')"
                @click="openCreateDialog(column.status)"
              >
                <oc-icon name="add" size="small" />
              </button>
            </header>

            <div class="kanban-column-body">
              <article
                v-for="task in column.tasks"
                :key="task.id"
                class="kanban-card"
                :class="{
                  'is-completed': isDone(task),
                  'is-just-moved': recentlyMovedId === task.id
                }"
                draggable="true"
                @click="onCardClick(task)"
                @dragstart="onDragStart(task, $event)"
                @dragend="onDragEnd($event)"
              >
                <button type="button" class="kanban-card-title" @click.stop="openEditDialog(task)">
                  {{ task.title }}
                </button>
                <p v-if="task.description" class="kanban-card-desc">
                  <template
                    v-for="(part, partIndex) in splitTaskLinks(task.description)"
                    :key="partIndex"
                  >
                    <a
                      v-if="part.href"
                      :href="part.href"
                      class="task-inline-link"
                      draggable="false"
                      @click.stop="onCardLinkClick(task, part.href, $event)"
                      >{{ part.text }}</a
                    >
                    <template v-else>{{ part.text }}</template>
                  </template>
                </p>
                <div class="task-meta">
                  <span v-if="task.due" class="task-due" :class="{ 'is-overdue': isOverdue(task) }">
                    <oc-icon name="calendar-event" size="small" />
                    <span>{{ formatDue(task.due) }}</span>
                  </span>
                  <span v-if="isOverdue(task)" class="task-badge task-badge--overdue">
                    {{ $gettext('Overdue') }}
                  </span>
                  <span v-if="task.priority" class="task-badge">
                    {{ priorityLabel(task.priority) }}
                  </span>
                </div>
                <div class="kanban-card-footer">
                  <span class="kanban-calendar">
                    <span
                      class="task-group-dot"
                      :style="{ backgroundColor: calendarColor(task.calendarId) }"
                      aria-hidden="true"
                    />
                    <span>{{ calendarName(task.calendarId) }}</span>
                  </span>
                  <button
                    type="button"
                    class="task-delete"
                    :aria-label="$gettext('Delete task')"
                    :title="$gettext('Delete task')"
                    @click.stop="confirmDelete(task)"
                  >
                    <oc-icon name="delete-bin" size="small" />
                  </button>
                </div>
              </article>
            </div>
          </section>
        </div>
      </div>
    </ConnectionGate>

    <TaskDialog
      :open="showDialog"
      :edit-mode="editMode"
      :task="editingTask"
      :calendars="calendars"
      :default-calendar-url="defaultTaskCalendarUrl"
      :default-status="createStatus"
      @close="closeDialog"
      @save="saveTask"
      @delete="onDeleteFromDialog"
    />
  </main>
</template>

<script setup lang="ts">
/**
 * TasksView – page shell for the tasks app.
 *
 * The page is wiring-only: the list/write logic lives in
 * `useTasksView`, the task form dialog in `components/tasks/TaskDialog.vue`.
 * The rendered DOM, classes and e2e selectors are unchanged.
 */
import { onMounted, onUnmounted, ref } from 'vue'
import { useGettext } from 'vue3-gettext'
import { useTasksView } from '../composables/useTasksView'
import { openTaskLink, splitTaskLinks } from '../composables/taskLinks'
import ConnectionGate from '../components/ConnectionGate.vue'
import PageHeaderActions from '../components/PageHeaderActions.vue'
import TaskDialog from '../components/tasks/TaskDialog.vue'
import type { Task, TaskStatus } from '../types'

defineOptions({ name: 'TasksView' })

const { $gettext } = useGettext()

const {
  calendars,
  tasks,
  loading,
  errorMessage,
  filter,
  filterOptions,
  viewMode,
  kanbanColumns,
  columnOrder,
  setColumnOrder,
  initialized,
  showDialog,
  editMode,
  editingTask,
  createStatus,
  visibleTasks,
  groups,
  defaultTaskCalendarUrl,
  loadInitial,
  setViewMode,
  isCompleted,
  isDone,
  isOverdue,
  formatDue,
  priorityLabel,
  toggleComplete,
  moveTask,
  openCreateDialog,
  openEditDialog,
  closeDialog,
  saveTask,
  confirmDelete,
  onDeleteFromDialog
} = useTasksView()

let dragTaskId: string | null = null
let suppressCardClick = false
const draggingColumn = ref<TaskStatus | null>(null)
const columnDrop = ref<{ status: TaskStatus; position: 'before' | 'after' } | null>(null)
const recentlyMovedId = ref<string | null>(null)
let movedTimer: ReturnType<typeof setTimeout> | undefined

function pulseMoved(id: string) {
  recentlyMovedId.value = id
  if (movedTimer) clearTimeout(movedTimer)
  movedTimer = setTimeout(() => {
    recentlyMovedId.value = null
  }, 450)
}

onUnmounted(() => {
  if (movedTimer) clearTimeout(movedTimer)
})

function calendarName(url: string): string {
  return (
    calendars.value.find((calendar) => calendar.url === url)?.displayName || $gettext('Calendar')
  )
}

function calendarColor(url: string): string {
  return (
    calendars.value.find((calendar) => calendar.url === url)?.color ||
    'var(--oc-role-outline-variant, #bfc8cc)'
  )
}

function onCardLinkClick(task: Task, href: string, event: MouseEvent) {
  if (!openTaskLink(href, event)) openEditDialog(task)
}

function onCardClick(task: Task) {
  if (suppressCardClick) return
  openEditDialog(task)
}

function onDragStart(task: Task, event: DragEvent) {
  dragTaskId = task.id
  suppressCardClick = true
  const el = event.currentTarget as HTMLElement | null
  el?.classList.add('is-dragging')
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', task.id)
  }
}

function onDragEnd(event: DragEvent) {
  dragTaskId = null
  const el = event.currentTarget as HTMLElement | null
  el?.classList.remove('is-dragging')
  document
    .querySelectorAll('.kanban-column.is-drag-over')
    .forEach((column) => column.classList.remove('is-drag-over'))
  setTimeout(() => {
    suppressCardClick = false
  }, 120)
}

function onColumnDragStart(status: TaskStatus, event: DragEvent) {
  draggingColumn.value = status
  columnDrop.value = null
  dragTaskId = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-planner-column', status)
  }
}

function onColumnDragEnd() {
  draggingColumn.value = null
  columnDrop.value = null
}

function columnDropPosition(column: HTMLElement, event: DragEvent): 'before' | 'after' {
  const rect = column.getBoundingClientRect()
  return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
}

function reorderColumn(dragged: TaskStatus, target: TaskStatus, position: 'before' | 'after') {
  if (dragged === target) return
  const order = columnOrder.value.filter((status) => status !== dragged)
  const targetIndex = order.indexOf(target)
  if (targetIndex === -1) return
  order.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, dragged)
  setColumnOrder(order)
}

function onColumnDragEnter(event: DragEvent) {
  if (draggingColumn.value) return
  const column = event.currentTarget as HTMLElement | null
  column?.classList.add('is-drag-over')
}

function onColumnDragLeave(event: DragEvent) {
  const column = event.currentTarget as HTMLElement | null
  if (!column) return
  const next = event.relatedTarget as Node | null
  if (!next || !column.contains(next)) {
    column.classList.remove('is-drag-over')
    if (columnDrop.value?.status === column.dataset.status) columnDrop.value = null
  }
}

function onDragOver(event: DragEvent) {
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (draggingColumn.value) {
    const column = event.currentTarget as HTMLElement | null
    const status = column?.dataset.status as TaskStatus | undefined
    if (!column || !status || status === draggingColumn.value) {
      columnDrop.value = null
      return
    }
    columnDrop.value = { status, position: columnDropPosition(column, event) }
    return
  }
  onColumnDragEnter(event)
}

async function onDrop(status: TaskStatus, event: DragEvent) {
  const column = event.currentTarget as HTMLElement | null
  column?.classList.remove('is-drag-over')
  if (draggingColumn.value) {
    const dragged = draggingColumn.value
    const position =
      columnDrop.value?.status === status
        ? columnDrop.value.position
        : column
          ? columnDropPosition(column, event)
          : 'after'
    draggingColumn.value = null
    columnDrop.value = null
    reorderColumn(dragged, status, position)
    return
  }
  const id = dragTaskId || event.dataTransfer?.getData('text/plain')
  dragTaskId = null
  if (!id) return
  const task = tasks.value.find((entry) => entry.id === id)
  if (!task) return
  const ok = await moveTask(task, status)
  if (ok) pulseMoved(task.id)
}

onMounted(loadInitial)
</script>

<style scoped>
.tasks-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 16px;
  gap: 16px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.page-title-row {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-basis: 100%;
}
.page-title {
  font-size: 1.25rem;
  font-weight: 600;
}
/* Row 2: the switch left, "New task" right (DOM keeps the button first for the
   tab order). */
.toolbar-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  order: 1;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  order: 2;
  margin-inline-start: auto;
}

.filter-group,
.view-switch {
  display: inline-flex;
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 16px;
  overflow: hidden;
  background: var(--oc-role-surface, #fbfcfe);
}
.filter-chip {
  border: none;
  background: transparent;
  color: var(--oc-role-on-surface, #191c1d);
  font-size: 0.8125rem;
  padding: 5px 12px;
  cursor: pointer;
}
.filter-chip:hover {
  background: var(--oc-role-surface-container-low, #f2f4f5);
}
.filter-chip--active {
  background: var(--oc-role-secondary-container, #cfe6f1);
  font-weight: 600;
}
.filter-chip:focus-visible {
  outline: 2px solid var(--oc-role-secondary, #20434f);
  outline-offset: -2px;
}

.form-label {
  display: block;
  font-size: 0.8125rem;
  font-weight: 500;
  margin-bottom: 4px;
  color: var(--oc-role-on-surface-variant, #40484c);
}

.form-input {
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 4px;
  padding: 8px 12px;
  font-size: 0.875rem;
  background: var(--oc-role-surface, #fbfcfe);
  color: var(--oc-role-on-surface, #191c1d);
  box-sizing: border-box;
}
.form-input:focus {
  outline: none;
  border-color: var(--oc-role-secondary, #20434f);
}
.form-select {
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 4px;
  padding: 8px 10px;
  font-size: 0.875rem;
  background: var(--oc-role-surface, #fbfcfe);
  color: var(--oc-role-on-surface, #191c1d);
  height: 36px;
  box-sizing: border-box;
}
.form-select:focus {
  outline: none;
  border-color: var(--oc-role-secondary, #20434f);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px;
  color: var(--oc-role-on-surface-variant, #40484c);
}

.error-banner {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  background: var(--oc-role-error-container, #ffdad6);
  border-radius: 8px;
  padding: 16px;
  color: var(--oc-role-on-error-container, #410002);
}
.error-text {
  font-size: 0.875rem;
}
.error-hint {
  font-size: 0.8125rem;
  margin-top: 4px;
}

.task-scroll {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* `flex-shrink: 0`: a flex child with `overflow: hidden` may shrink below its
   content, so with many tasks every group was squeezed into the scroll area
   (cut-off rows) instead of the list scrolling. */
.task-scroll--kanban {
  overflow: hidden;
}

.kanban-board {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 12px;
  overflow: auto;
  align-items: stretch;
  padding-bottom: 4px;
}
.kanban-column {
  flex: 1 0 240px;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 12px;
  background: var(--oc-role-surface-container-low, #f2f4f5);
  overflow: hidden;
  transition:
    background-color 0.15s ease,
    box-shadow 0.15s ease,
    border-color 0.15s ease;
}
.kanban-column.is-drag-over {
  border-color: var(--oc-role-secondary, #20434f);
  background: var(--oc-role-secondary-container, #d4e4ec);
  box-shadow: inset 0 0 0 2px var(--oc-role-secondary, #20434f);
}
.kanban-column-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  background: var(--oc-role-surface-container, #eceef0);
  cursor: grab;
  user-select: none;
}
.kanban-column-header:active {
  cursor: grabbing;
}
.kanban-column.is-column-dragging {
  opacity: 0.55;
}
.kanban-column.is-column-drop-before {
  box-shadow: inset 3px 0 0 var(--oc-role-secondary, #20434f);
}
.kanban-column.is-column-drop-after {
  box-shadow: inset -3px 0 0 var(--oc-role-secondary, #20434f);
}
.kanban-column-title {
  font-size: 0.8125rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.kanban-column--collapsed {
  flex: 0 0 52px;
  width: 52px;
  min-width: 52px;
  max-width: 52px;
}
.kanban-column--collapsed .kanban-column-header {
  height: 100%;
  min-height: 160px;
  justify-content: flex-start;
  padding: 14px 0;
  cursor: default;
  writing-mode: vertical-rl;
  text-orientation: mixed;
}
.kanban-column--collapsed .kanban-column-title {
  white-space: nowrap;
}
.kanban-column--collapsed .task-group-count,
.kanban-column--collapsed .kanban-add {
  display: none;
}
.kanban-column--collapsed .kanban-column-body {
  position: absolute;
  inset: 0;
  min-height: 0;
  padding: 0;
  gap: 0;
  pointer-events: none;
}
.kanban-column--collapsed {
  position: relative;
}
.kanban-column--collapsed .kanban-column-body > * {
  display: none;
}
.kanban-column--collapsed.is-drag-over {
  background: var(--oc-role-secondary-container, #d4e4ec);
}
.kanban-add {
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--oc-role-on-surface-variant, #40484c);
  cursor: pointer;
}
.kanban-add:hover,
.kanban-add:focus-visible {
  background: var(--oc-role-surface-container-lowest, #ffffff);
  color: var(--oc-role-on-surface, #191c1d);
}
.kanban-add:focus-visible {
  outline: 2px solid var(--oc-role-secondary, #20434f);
  outline-offset: 2px;
}
.kanban-column-body {
  flex: 1;
  min-height: 80px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  overflow-y: auto;
}
.kanban-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 8px;
  background: var(--oc-role-surface-container-lowest, #ffffff);
  cursor: grab;
  user-select: none;
  transition:
    transform 0.16s ease,
    box-shadow 0.16s ease,
    opacity 0.16s ease;
}
.kanban-card:active {
  cursor: grabbing;
}
.kanban-card.is-dragging {
  opacity: 0.55;
  transform: scale(1.03) rotate(-1deg);
  box-shadow: 0 12px 26px rgba(0, 0, 0, 0.28);
}
.kanban-card.is-just-moved {
  animation: kanban-card-settle 0.32s cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes kanban-card-settle {
  0% {
    opacity: 0.4;
    transform: translateY(-10px) scale(1.03);
  }
  60% {
    opacity: 1;
    transform: translateY(2px) scale(0.995);
  }
  100% {
    opacity: 1;
    transform: none;
  }
}
.kanban-card.is-completed .kanban-card-title {
  text-decoration: line-through;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.kanban-card-title {
  background: none;
  border: none;
  padding: 0;
  text-align: left;
  font: inherit;
  font-size: 0.875rem;
  font-weight: 500;
  color: inherit;
  cursor: pointer;
}
.kanban-card-title:focus-visible {
  outline: 2px solid var(--oc-role-secondary, #20434f);
  outline-offset: 2px;
  border-radius: 4px;
}
.kanban-card-desc {
  margin: 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: pre-line;
  overflow-wrap: anywhere;
  font-size: 0.78rem;
  line-height: 1.4;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.task-inline-link {
  color: var(--oc-role-secondary, #20434f);
  font-weight: 500;
  text-decoration: underline;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 2px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.kanban-calendar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 0.75rem;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.kanban-calendar span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kanban-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}
.kanban-load-more,
.task-load-more {
  display: flex;
  justify-content: center;
  padding: 8px 0;
}

.task-group {
  flex-shrink: 0;
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 12px;
  background: var(--oc-role-surface-container-lowest, #ffffff);
  overflow: hidden;
}

.task-group-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding: 10px 16px;
  color: var(--oc-role-on-surface-variant, #40484c);
  border-bottom: 1px solid var(--oc-role-surface-container, #eceef0);
}
.task-group-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}
.task-group-count {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--oc-role-on-surface-variant, #40484c);
  background: var(--oc-role-surface-container, #eceef0);
  border-radius: 10px;
  padding: 0 8px;
}

.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.task-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--oc-role-surface-container, #eceef0);
  content-visibility: auto;
  contain-intrinsic-size: auto 56px;
}
.task-row:last-child {
  border-bottom: none;
}
.task-row:hover {
  background: var(--oc-role-surface-container-low, #f2f4f5);
}

.task-checkbox {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  accent-color: var(--oc-role-secondary, #20434f);
  cursor: pointer;
}
.task-checkbox:focus-visible {
  outline: 2px solid var(--oc-role-secondary, #20434f);
  outline-offset: 2px;
}

.task-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  background: none;
  border: none;
  padding: 0;
  text-align: left;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.task-main:focus-visible {
  outline: 2px solid var(--oc-role-secondary, #20434f);
  outline-offset: 2px;
  border-radius: 4px;
}
.task-title {
  font-size: 0.875rem;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.is-completed .task-title {
  text-decoration: line-through;
  color: var(--oc-role-on-surface-variant, #40484c);
}

.task-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.75rem;
}
.task-due {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.task-due.is-overdue {
  color: var(--oc-role-error, #ba1a1a);
  font-weight: 600;
}

.task-badge {
  border-radius: 10px;
  padding: 0 8px;
  background: var(--oc-role-surface-container, #eceef0);
  color: var(--oc-role-on-surface-variant, #40484c);
  font-size: 0.6875rem;
  font-weight: 500;
}
.task-badge--overdue {
  background: var(--oc-role-error-container, #ffdad6);
  color: var(--oc-role-on-error-container, #410002);
}

.task-delete {
  background: none;
  border: none;
  cursor: pointer;
  padding: 4px;
  border-radius: 50%;
  color: var(--oc-role-on-surface-variant, #40484c);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.task-delete:hover {
  color: var(--oc-role-error, #ba1a1a);
}
.task-delete:focus-visible {
  outline: 2px solid var(--oc-role-secondary, #20434f);
  outline-offset: 2px;
}

@media (max-width: 640px) {
  .tasks-page {
    padding: 8px;
  }
}
</style>
