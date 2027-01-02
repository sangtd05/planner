import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { getAdminConfig } from '../config/appConfig'
import { isAuthenticated, watchAccessToken } from '../jmap/auth'
import { jmapAccountId, jmapCall } from '../jmap/client'
import {
  deleteSettingPath,
  FILES_SIDEBAR_PATH,
  isValidSettingValue,
  normalizeFilesSidebar,
  parseSettingsDocument,
  readSettingPath,
  resolveSettings,
  serializeSettingsDocument,
  writeSettingPath,
  type SettingPath,
  type Settings
} from './schema'

const SAVE_DEBOUNCE_MS = 500
const LEGACY_BIRTHDAY_KEY = 'cc-birthday-sync-enabled'
const LOCAL_SETTINGS_KEY = 'planner.settings.local'

export interface UseSettings {
  settings: ComputedRef<Settings>
  loaded: Ref<boolean>
  error: Ref<string | null>
  update: (path: SettingPath, value: unknown) => void
  isLocked: (path: SettingPath) => boolean
  reload: () => Promise<void>
}

function readLocalSettings(): Record<string, unknown> {
  try {
    const raw = typeof localStorage === 'undefined' ? '' : localStorage.getItem(LOCAL_SETTINGS_KEY) || ''
    return raw ? parseSettingsDocument(raw) : {}
  } catch {
    return {}
  }
}

function writeLocalSettings(doc: Record<string, unknown>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_SETTINGS_KEY, serializeSettingsDocument(doc))
    }
  } catch {
    /* storage unavailable */
  }
}

let settingsCalendarIdCache = ''

async function settingsCalendarId(): Promise<string> {
  if (settingsCalendarIdCache) return settingsCalendarIdCache
  const accountId = await jmapAccountId()
  const response = await jmapCall('Calendar/get', {
    accountId,
    properties: ['id', 'isDefault', 'sortOrder']
  })
  const list = Array.isArray(response.list)
    ? (response.list.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object'))
    : []
  const preferred = list.find((entry) => entry.isDefault === true) ?? list[0]
  if (!preferred || typeof preferred.id !== 'string') throw new Error('No calendar available for settings')
  settingsCalendarIdCache = preferred.id
  return settingsCalendarIdCache
}

async function readStoredSettings(): Promise<Record<string, unknown>> {
  if (!isAuthenticated()) throw new Error('not signed in')
  const accountId = await jmapAccountId()
  const calendarId = await settingsCalendarId()
  const response = await jmapCall('Calendar/get', {
    accountId,
    ids: [calendarId],
    properties: ['id', 'privateMetadata']
  })
  const obj = Array.isArray(response.list)
    ? response.list.find((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    : null
  const privateMetadata =
    obj && obj.privateMetadata && typeof obj.privateMetadata === 'object'
      ? (obj.privateMetadata as Record<string, unknown>)
      : {}
  const namespace =
    privateMetadata['sangtd.net'] && typeof privateMetadata['sangtd.net'] === 'object'
      ? (privateMetadata['sangtd.net'] as Record<string, unknown>)
      : {}
  const planner =
    namespace.planner && typeof namespace.planner === 'object'
      ? (namespace.planner as Record<string, unknown>)
      : {}
  const text = typeof planner.settings === 'string' ? planner.settings : ''
  if (text) return parseSettingsDocument(text)
  return readLocalSettings()
}

export async function loadUserSettings(): Promise<Record<string, unknown>> {
  try {
    return await readStoredSettings()
  } catch (err) {
    console.warn('[planner] settings read failed:', err)
    return readLocalSettings()
  }
}

export async function saveUserSettings(doc: Record<string, unknown>): Promise<void> {
  const accountId = await jmapAccountId()
  const calendarId = await settingsCalendarId()
  let namespace: Record<string, unknown> = {}
  try {
    const current = await jmapCall('Calendar/get', {
      accountId,
      ids: [calendarId],
      properties: ['id', 'privateMetadata']
    })
    const obj = Array.isArray(current.list)
      ? current.list.find(
          (entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object'
        )
      : null
    const privateMetadata =
      obj && obj.privateMetadata && typeof obj.privateMetadata === 'object'
        ? (obj.privateMetadata as Record<string, unknown>)
        : {}
    if (privateMetadata['sangtd.net'] && typeof privateMetadata['sangtd.net'] === 'object') {
      namespace = privateMetadata['sangtd.net'] as Record<string, unknown>
    }
  } catch {
    namespace = {}
  }
  const planner =
    namespace.planner && typeof namespace.planner === 'object'
      ? { ...(namespace.planner as Record<string, unknown>) }
      : {}
  planner.settings = serializeSettingsDocument(doc)
  namespace = { ...namespace, planner }
  const response = await jmapCall('Calendar/set', {
    accountId,
    update: {
      [calendarId]: {
        'privateMetadata/sangtd.net': namespace
      }
    }
  })
  const updated = response.updated as Record<string, unknown> | undefined
  if (!updated || !(calendarId in updated)) {
    const notUpdated = response.notUpdated as Record<string, Record<string, unknown>> | undefined
    const fail = notUpdated?.[calendarId]
    const message = String(fail?.description || fail?.type || 'Saving settings failed')
    if (/notFound|notFound|not found/i.test(message)) {
      writeLocalSettings(doc)
      return
    }
    throw new Error(message)
  }
}

const userDocument = ref<Record<string, unknown>>({})
const loaded = ref(false)
const error = ref<string | null>(null)
const adminConfig = ref(getAdminConfig())

let loadPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

interface PendingChange {
  readonly value: unknown
}
const pending: Map<SettingPath, PendingChange> = new Map()

let saveChain: Promise<void> = Promise.resolve()

function clearSaveTimer(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
}

async function persist(): Promise<void> {
  if (pending.size === 0) return
  if (!isAuthenticated()) return
  const snapshot = [...pending.entries()]
  let serverDoc: Record<string, unknown>
  try {
    serverDoc = await readStoredSettings()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    error.value = `Could not read the stored settings before saving (${message}) — the change is kept and retried`
    console.warn('[planner] settings read before save failed, change queued:', err)
    return
  }
  try {
    const merged = serverDoc
    for (const [path, change] of snapshot) {
      if (change.value === undefined) deleteSettingPath(merged, path)
      else writeSettingPath(merged, path, change.value)
    }
    await saveUserSettings(merged)
    for (const [path, change] of snapshot) {
      if (pending.get(path) === change) pending.delete(path)
    }
    error.value = null
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    console.error('[planner] saving settings failed:', err)
  }
}

function enqueuePersist(): Promise<void> {
  saveChain = saveChain.then(() => persist())
  return saveChain
}

function scheduleSave(): void {
  clearSaveTimer()
  saveTimer = setTimeout(() => {
    saveTimer = null
    void enqueuePersist()
  }, SAVE_DEBOUNCE_MS)
}

function migrateFilesSidebarBoolean(doc: Record<string, unknown>): boolean {
  const stored = readSettingPath(doc, FILES_SIDEBAR_PATH)
  if (typeof stored !== 'boolean') return false
  writeSettingPath(doc, FILES_SIDEBAR_PATH, normalizeFilesSidebar(stored))
  return true
}

function migrateLegacyBirthdayToggle(doc: Record<string, unknown>): boolean {
  let legacy: string | null = null
  try {
    legacy = localStorage.getItem(LEGACY_BIRTHDAY_KEY)
  } catch {
    return false
  }
  if (legacy === null) return false
  const birthdays =
    typeof doc.birthdays === 'object' && doc.birthdays !== null
      ? (doc.birthdays as Record<string, unknown>)
      : null
  if (birthdays === null || typeof birthdays.enabled !== 'boolean') {
    writeSettingPath(doc, 'birthdays.enabled', legacy === '1')
  }
  try {
    localStorage.removeItem(LEGACY_BIRTHDAY_KEY)
  } catch {
    /* localStorage unavailable */
  }
  return true
}

function migrateDocument(doc: Record<string, unknown>): boolean {
  const filesSidebarMigrated = migrateFilesSidebarBoolean(doc)
  const birthdayMigrated = migrateLegacyBirthdayToggle(doc)
  if (filesSidebarMigrated) {
    pending.set(FILES_SIDEBAR_PATH, { value: readSettingPath(doc, FILES_SIDEBAR_PATH) })
  }
  if (birthdayMigrated) {
    pending.set('birthdays.enabled', { value: readSettingPath(doc, 'birthdays.enabled') })
  }
  return filesSidebarMigrated || birthdayMigrated
}

async function doLoad(): Promise<void> {
  adminConfig.value = getAdminConfig()
  const doc = await loadUserSettings()
  migrateDocument(doc)
  userDocument.value = doc
  loaded.value = true
  if (pending.size > 0) await enqueuePersist()
}

function load(): Promise<void> {
  if (!isAuthenticated()) return Promise.resolve()
  if (!loadPromise) loadPromise = doLoad()
  return loadPromise
}

let authWatchStop: (() => void) | null = null

function startLoadWhenAuthenticated(): void {
  if (isAuthenticated()) {
    void load()
    return
  }
  if (authWatchStop) return
  authWatchStop = watchAccessToken(() => {
    const stop = authWatchStop
    authWatchStop = null
    stop?.()
    void load()
  })
}

export const SETTINGS_LOAD_TIMEOUT_MS = 3000

export function whenSettingsLoaded(timeoutMs: number = SETTINGS_LOAD_TIMEOUT_MS): Promise<boolean> {
  if (loaded.value) return Promise.resolve(true)
  startLoadWhenAuthenticated()
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let stop: (() => void) | null = null
    const finish = (arrived: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      stop?.()
      stop = null
      resolve(arrived)
    }
    timer = setTimeout(() => finish(false), timeoutMs)
    stop = watch(loaded, (arrived) => {
      if (arrived) finish(true)
    })
  })
}

let unloadHookRegistered = false
function registerUnloadHook(): void {
  if (unloadHookRegistered || typeof window === 'undefined') return
  unloadHookRegistered = true
  window.addEventListener('pagehide', () => {
    void flushSettingsSave()
  })
}

export function useSettings(): UseSettings {
  adminConfig.value = getAdminConfig()
  registerUnloadHook()
  startLoadWhenAuthenticated()
  const settings = computed<Settings>(() => resolveSettings(userDocument.value, adminConfig.value))

  function update(path: SettingPath, value: unknown): void {
    if (isLocked(path)) {
      console.warn('[planner] refusing to update the admin-locked setting', path)
      return
    }
    if (value !== undefined && !isValidSettingValue(path, value)) {
      console.warn('[planner] refusing an invalid settings value for', path, value)
      return
    }
    const next: Record<string, unknown> = JSON.parse(JSON.stringify(userDocument.value))
    if (value === undefined) deleteSettingPath(next, path)
    else writeSettingPath(next, path, value)
    userDocument.value = next
    pending.set(path, { value })
    scheduleSave()
  }

  function isLocked(path: SettingPath): boolean {
    const locked = getAdminConfig().locked
    return Array.isArray(locked) && locked.includes(path)
  }

  async function reload(): Promise<void> {
    if (loadPromise) await loadPromise
    loadPromise = null
    await load()
  }

  return { settings, loaded, error, update, isLocked, reload }
}

export function resetSettingsStore(): void {
  authWatchStop?.()
  authWatchStop = null
  clearSaveTimer()
  userDocument.value = {}
  loaded.value = false
  error.value = null
  adminConfig.value = getAdminConfig()
  loadPromise = null
  settingsCalendarIdCache = ''
  pending.clear()
  saveChain = Promise.resolve()
}

export async function flushSettingsSave(): Promise<void> {
  if (saveTimer !== null) clearSaveTimer()
  if (pending.size > 0) await enqueuePersist()
  await saveChain
}
