<!--
  TaskDialog – the "New/Edit Task" modal of the Tasks page.

  Moved out of `views/Tasks.vue`. Owns the form state (title, description, due
  date/time, priority, calendar) and the modal a11y; emits the normalised fields
  on save and `delete` for the in-dialog delete button.

    props:
      open: boolean
      editMode: boolean
      task: Task | null        the task being edited (null = create)
      calendars: CalendarCollection[]   calendar choices
      defaultCalendarUrl: string         prefill for a new task
    emits:
      close
      save [fields: { title, description?, due?, priority, calendarUrl }]
      delete
-->
<template>
  <Teleport to="body">
    <div v-if="open" class="modal-overlay" @click.self="saveAndClose">
      <div
        ref="taskPanelRef"
        class="modal-panel task-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-dialog-title"
      >
        <header class="task-drawer-header">
          <h2 id="task-dialog-title" class="modal-title">
            {{ editMode ? $gettext('Edit task') : $gettext('New task') }}
          </h2>
          <button
            type="button"
            class="task-drawer-close"
            :aria-label="$gettext('Close')"
            :title="$gettext('Close')"
            @click="emit('close')"
          >
            <oc-icon name="close" size="small" />
          </button>
        </header>

        <form class="modal-form task-drawer-form" @submit.prevent="onSubmit">
          <div class="task-drawer-body">
            <oc-text-input v-model="taskForm.title" :label="$gettext('Title')" />
            <div ref="descriptionWrapRef" class="task-description" @input="resizeDescription">
              <oc-textarea v-model="taskForm.description" :label="$gettext('Description')" />
            </div>
            <div v-if="descriptionLinks.length" class="task-description-links">
              <span class="task-description-links-label">{{ $gettext('Links') }}</span>
              <div class="task-description-links-list">
                <a
                  v-for="link in descriptionLinks"
                  :key="link.href"
                  :href="link.href"
                  class="task-description-link"
                  :title="$gettext('Ctrl+click to open in a new tab')"
                  @click="onDescriptionLinkClick(link.href, $event)"
                >
                  {{ link.label }}
                </a>
              </div>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="task-due-date">{{ $gettext('Due date') }}</label>
                <input
                  id="task-due-date"
                  v-model="taskForm.dueDate"
                  type="date"
                  class="form-input"
                  @change="onDueDateChange"
                />
              </div>
              <div class="form-group">
                <label class="form-label" for="task-due-time">{{ $gettext('Due time') }}</label>
                <input
                  id="task-due-time"
                  v-model="taskForm.dueTime"
                  type="time"
                  class="form-input"
                  :disabled="!taskForm.dueDate"
                />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="task-priority">{{ $gettext('Priority') }}</label>
                <select id="task-priority" v-model="taskForm.priorityLevel" class="form-select">
                  <option
                    v-for="option in priorityOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="task-status">{{ $gettext('Status') }}</label>
                <select id="task-status" v-model="taskForm.status" class="form-select">
                  <option v-for="option in statusOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="task-calendar">{{ $gettext('Calendar') }}</label>
              <select id="task-calendar" v-model="taskForm.calendarUrl" class="form-select">
                <option v-for="cal in calendars" :key="cal.url" :value="cal.url">
                  {{ cal.displayName }}
                </option>
              </select>
            </div>
          </div>

          <div class="modal-actions task-drawer-actions">
            <oc-button
              v-if="editMode"
              appearance="outline"
              :disabled="!task"
              @click="emit('delete')"
            >
              <oc-icon name="delete-bin" size="small" />
              <span>{{ $gettext('Delete') }}</span>
            </oc-button>
            <div class="spacer" />
            <oc-button appearance="outline" @click="emit('close')">
              {{ $gettext('Cancel') }}
            </oc-button>
            <oc-button
              appearance="filled"
              submit="submit"
              :disabled="!taskForm.title.trim() || !isDirty"
            >
              {{ $gettext('Save') }}
            </oc-button>
          </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useGettext } from 'vue3-gettext'
import { useModalA11y } from '../../composables/useModalA11y'
import {
  PRIORITY_BY_LEVEL,
  priorityLevelOf,
  type PriorityLevel
} from '../../composables/useTasksView'
import { extractTaskLinks, openTaskLink } from '../../composables/taskLinks'
import type { CalendarCollection, Task, TaskStatus } from '../../types'
import '../../styles/modal.css'

defineOptions({ name: 'TaskDialog' })

const props = defineProps<{
  open: boolean
  editMode: boolean
  task: Task | null
  calendars: CalendarCollection[]
  defaultCalendarUrl: string
}>()

const emit = defineEmits<{
  close: []
  save: [
    fields: {
      title: string
      description?: string
      due?: string
      priority: number
      status: TaskStatus
      calendarUrl: string
    }
  ]
  delete: []
}>()

const { $gettext } = useGettext()

const taskPanelRef = ref<HTMLElement | null>(null)
const descriptionWrapRef = ref<HTMLElement | null>(null)
useModalA11y(
  taskPanelRef,
  computed(() => props.open),
  { onClose: saveAndClose }
)

const taskForm = ref({
  title: '',
  description: '',
  dueDate: '',
  dueTime: '',
  priorityLevel: 'none' as PriorityLevel,
  status: 'NEEDS-ACTION' as TaskStatus,
  calendarUrl: ''
})

const priorityOptions = computed(() => [
  { value: 'none' as PriorityLevel, label: $gettext('None') },
  { value: 'low' as PriorityLevel, label: $gettext('Low') },
  { value: 'medium' as PriorityLevel, label: $gettext('Medium') },
  { value: 'high' as PriorityLevel, label: $gettext('High') }
])

const statusOptions = computed(() => [
  { value: 'NEEDS-ACTION' as TaskStatus, label: $gettext('To do') },
  { value: 'IN-PROCESS' as TaskStatus, label: $gettext('In progress') },
  { value: 'COMPLETED' as TaskStatus, label: $gettext('Completed') },
  { value: 'CANCELLED' as TaskStatus, label: $gettext('Cancelled') }
])

function resetForm() {
  taskForm.value = {
    title: '',
    description: '',
    dueDate: '',
    dueTime: '',
    priorityLevel: 'none',
    status: 'NEEDS-ACTION',
    calendarUrl: props.defaultCalendarUrl || props.calendars[0]?.url || ''
  }
}

function currentFields() {
  const title = taskForm.value.title.trim()
  const calendarUrl = taskForm.value.calendarUrl || props.calendars[0]?.url || ''
  return {
    title,
    description: taskForm.value.description.trim() || undefined,
    due: formDue(),
    priority: PRIORITY_BY_LEVEL[taskForm.value.priorityLevel],
    status: taskForm.value.status,
    calendarUrl
  }
}

const initialSnapshot = ref('')
const isDirty = computed(() => JSON.stringify(currentFields()) !== initialSnapshot.value)

/** Fill the form when the dialog opens (create: defaults; edit: from the task). */
watch(
  () => [props.open, props.task] as const,
  () => {
    if (!props.open) return
    const task = props.task
    if (props.editMode && task) {
      taskForm.value = {
        title: task.title,
        description: task.description || '',
        dueDate: task.due ? task.due.slice(0, 10) : '',
        dueTime: task.due && task.due.includes(' ') ? task.due.slice(11) : '',
        priorityLevel: priorityLevelOf(task.priority),
        status: task.status,
        calendarUrl: task.calendarId
      }
    } else {
      resetForm()
    }
    initialSnapshot.value = JSON.stringify(currentFields())
    nextTick(resizeDescription)
  },
  { immediate: true }
)

const descriptionLinks = computed(() => extractTaskLinks(taskForm.value.description))

function onDescriptionLinkClick(href: string, event: MouseEvent) {
  openTaskLink(href, event)
}

function onDueDateChange() {
  if (!taskForm.value.dueDate) taskForm.value.dueTime = ''
}

function formDue(): string | undefined {
  const { dueDate, dueTime } = taskForm.value
  if (!dueDate) return undefined
  return dueTime ? `${dueDate} ${dueTime}` : dueDate
}

function resizeDescription() {
  const textarea = descriptionWrapRef.value?.querySelector('textarea')
  if (!textarea) return
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.max(160, textarea.scrollHeight + 2)}px`
}

function onSubmit() {
  if (!isDirty.value) return
  const payload = currentFields()
  if (!payload.title) return
  if (!payload.calendarUrl) return
  emit('save', payload)
}

function saveAndClose() {
  if (taskForm.value.title.trim() && isDirty.value) {
    onSubmit()
    return
  }
  emit('close')
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: stretch;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.34);
  backdrop-filter: blur(2px);
  animation: task-backdrop-in 0.16s ease-out;
}

.modal-panel {
  display: flex;
  flex-direction: column;
  width: min(560px, 100vw);
  max-width: 100vw;
  height: 100%;
  max-height: 100%;
  padding: 0;
  overflow: hidden;
  border-radius: 0;
  border-left: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  background: var(--oc-role-surface-container-lowest, #ffffff);
  color: var(--oc-role-on-surface, #191c1d);
  box-shadow: -16px 0 48px rgba(0, 0, 0, 0.28);
  animation: task-drawer-in 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.task-drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  padding: 18px 20px 16px 24px;
  border-bottom: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  background: var(--oc-role-surface-container-lowest, #ffffff);
}
.task-drawer-close {
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--oc-role-on-surface-variant, #40484c);
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}
.task-drawer-close:hover,
.task-drawer-close:focus-visible {
  background: var(--oc-role-surface-container, #eceef0);
  color: var(--oc-role-on-surface, #191c1d);
  outline: none;
}

.modal-title {
  font-size: 1.35rem;
  font-weight: 650;
  line-height: 1.25;
  letter-spacing: -0.01em;
  margin: 0;
}

.modal-form {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 0;
}
.task-drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 20px 24px 30px;
  scrollbar-width: thin;
}
.task-drawer-body :deep(input:not([type='checkbox'])),
.task-drawer-body :deep(select),
.task-drawer-body :deep(textarea) {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 10px;
  background: var(--oc-role-surface-container-low, #f4f6f7);
  color: var(--oc-role-on-surface, #191c1d);
  font-size: 0.9rem;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease,
    background-color 0.15s ease;
}
.task-drawer-body :deep(input:not([type='checkbox'])),
.task-drawer-body :deep(select) {
  min-height: 40px;
}
.task-drawer-body :deep(input:not([type='checkbox'])):focus,
.task-drawer-body :deep(select):focus,
.task-drawer-body :deep(textarea):focus {
  outline: none;
  border-color: var(--oc-role-secondary, #20434f);
  background: var(--oc-role-surface-container-lowest, #ffffff);
  box-shadow: 0 0 0 3px rgba(32, 67, 79, 0.16);
}
.task-description :deep(textarea) {
  display: block;
  min-height: 160px;
  resize: none;
  overflow-y: hidden;
  field-sizing: content;
  line-height: 1.55;
  font-family: inherit;
}
.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.form-group {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.form-label {
  display: block;
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.01em;
  margin-bottom: 6px;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.form-input,
.form-select {
  width: 100%;
  box-sizing: border-box;
  min-height: 40px;
  padding: 9px 12px;
  border: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  border-radius: 10px;
  background: var(--oc-role-surface-container-low, #f4f6f7);
  color: var(--oc-role-on-surface, #191c1d);
  font-size: 0.9rem;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease,
    background-color 0.15s ease;
}
.form-input:focus,
.form-select:focus {
  outline: none;
  border-color: var(--oc-role-secondary, #20434f);
  background: var(--oc-role-surface-container-lowest, #ffffff);
  box-shadow: 0 0 0 3px rgba(32, 67, 79, 0.16);
}

.modal-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  padding: 14px 24px;
  margin: 0;
  border-top: 1px solid var(--oc-role-outline-variant, #bfc8cc);
  background: var(--oc-role-surface-container-low, #f4f6f7);
  box-shadow: 0 -6px 18px rgba(0, 0, 0, 0.04);
}
.spacer {
  flex: 1;
}

@keyframes task-backdrop-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes task-drawer-in {
  from {
    transform: translateX(32px);
    opacity: 0.6;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .modal-overlay,
  .modal-panel {
    animation: none;
  }
}

@media (max-width: 640px) {
  .form-row {
    grid-template-columns: 1fr;
  }
  .modal-panel {
    width: 100%;
    max-width: 100%;
    height: 100%;
    max-height: 100%;
    border-radius: 0;
  }
}

.task-description-links {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--oc-role-secondary, #20434f) 30%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--oc-role-secondary, #20434f) 6%, transparent);
}
.task-description-links-label {
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--oc-role-on-surface-variant, #40484c);
}
.task-description-links-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.task-description-link {
  display: inline-flex;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--oc-role-secondary, #20434f) 14%, transparent);
  color: var(--oc-role-secondary, #20434f);
  font-size: 0.8rem;
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 2px;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.task-description-link:hover {
  background: color-mix(in srgb, var(--oc-role-secondary, #20434f) 22%, transparent);
}
</style>
