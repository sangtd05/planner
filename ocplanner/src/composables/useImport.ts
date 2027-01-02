import { ref, type Ref } from 'vue'
import { useGettext } from 'vue3-gettext'
import { useMessages } from '@opencloud-eu/web-pkg'
import { useCalendarService } from './useCalendarService'
import { useContactsService } from './useContactsService'
import { createAddressBook, createCalendar } from './useCollections'
import {
  parseIcsImport,
  splitVcardsForImport,
  type IcsImportItem,
  type VcardImportItem
} from './importExport'

export type ImportKind = 'calendar' | 'contacts'

export interface ImportTarget {
  url: string
  displayName: string
}

export type ImportItem = IcsImportItem | VcardImportItem

export interface PreparedImport {
  kind: ImportKind
  items: ImportItem[]
  suggestedName: string
}

export interface ImportSelection {
  mode: 'existing' | 'new'
  targetUrl?: string
  newName?: string
}

export interface ImportCounts {
  kind: ImportKind
  created: number
  exists: number
  failed: number
  targetUrl: string | null
}

export interface ImportSummary {
  title: string
  status: 'success' | 'error'
}

export interface GettextApi {
  $gettext: (text: string) => string
  $ngettext: (
    singular: string,
    plural: string,
    n: number,
    params?: Record<string, string | number>
  ) => string
}

export function fileBaseName(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim()
}

export function summariseImport(
  kind: ImportKind,
  counts: Pick<ImportCounts, 'created' | 'exists' | 'failed'>,
  t: GettextApi
): ImportSummary {
  const { created, exists, failed } = counts
  const parts: string[] = []
  if (created > 0) {
    parts.push(
      kind === 'calendar'
        ? t.$ngettext('%{count} event imported', '%{count} events imported', created, {
            count: created
          })
        : t.$ngettext('%{count} contact imported', '%{count} contacts imported', created, {
            count: created
          })
    )
  }
  if (exists > 0) {
    parts.push(
      t.$ngettext(
        '%{count} item skipped (already exists)',
        '%{count} items skipped (already exist)',
        exists,
        { count: exists }
      )
    )
  }
  if (failed > 0) {
    parts.push(
      t.$ngettext('%{count} item failed', '%{count} items failed', failed, {
        count: failed
      })
    )
  }
  if (failed > 0 && created === 0) {
    return { title: parts.join(', ') || t.$gettext('Import failed'), status: 'error' }
  }
  if (created === 0 && exists > 0) {
    return { title: t.$gettext('Everything in this file already exists'), status: 'success' }
  }
  return { title: parts.join(', ') || t.$gettext('Nothing to import'), status: 'success' }
}

export function useImport(): {
  importBusy: Ref<boolean>
  prepareImport: (
    kind: ImportKind,
    text: string,
    fileName: string
  ) => Promise<PreparedImport | null>
  loadTargets: (kind: ImportKind) => Promise<ImportTarget[]>
  createImportTarget: (kind: ImportKind, name: string) => Promise<string | null>
  runImport: (prepared: PreparedImport, selection: ImportSelection) => Promise<ImportCounts | null>
  reportImport: (counts: ImportCounts, hint?: string) => void
  importInto: (
    prepared: PreparedImport,
    selection: ImportSelection,
    opts?: { hint?: string }
  ) => Promise<ImportCounts | null>
} {
  const { $gettext, $ngettext } = useGettext()
  const { showMessage, showErrorMessage } = useMessages()
  const { fetchCalendars, importEventIcs, importEventsBulk } = useCalendarService()
  const { fetchAddressBooks, importContactVcard, importContactsBulk } = useContactsService()
  const importBusy = ref(false)

  async function prepareImport(
    kind: ImportKind,
    text: string,
    fileName: string
  ): Promise<PreparedImport | null> {
    if (kind === 'calendar') {
      const { items, calendarName } = await parseIcsImport(text)
      if (items.length === 0) {
        showErrorMessage({ title: $gettext('No events found in file') })
        return null
      }
      return {
        kind,
        items,
        suggestedName: calendarName || fileBaseName(fileName) || $gettext('Calendar')
      }
    }
    const items = splitVcardsForImport(text)
    if (items.length === 0) {
      showErrorMessage({ title: $gettext('No contacts found in file') })
      return null
    }
    return { kind, items, suggestedName: fileBaseName(fileName) || $gettext('Contacts') }
  }

  async function loadTargets(kind: ImportKind): Promise<ImportTarget[]> {
    if (kind === 'calendar') {
      const cals = await fetchCalendars()
      return cals.map((c) => ({ url: c.url, displayName: c.displayName }))
    }
    const books = await fetchAddressBooks()
    return books.map((b) => ({ url: b.url, displayName: b.displayName }))
  }

  async function createImportTarget(kind: ImportKind, name: string): Promise<string | null> {
    const trimmed = name.trim()
    if (!trimmed) return null
    const candidates = [trimmed, `${trimmed}-${Date.now().toString(36)}`]
    for (const candidate of candidates) {
      try {
        return kind === 'calendar' ? await createCalendar(candidate) : await createAddressBook(candidate)
      } catch (err) {
        console.warn('[planner] create import target failed:', candidate, err)
      }
    }
    return null
  }

  async function runImport(
    prepared: PreparedImport,
    selection: ImportSelection
  ): Promise<ImportCounts | null> {
    importBusy.value = true
    try {
      let targetUrl = selection.mode === 'existing' ? (selection.targetUrl ?? '') : ''
      if (selection.mode === 'new') {
        const created = await createImportTarget(prepared.kind, selection.newName ?? '')
        if (!created) {
          showErrorMessage({
            title:
              prepared.kind === 'calendar'
                ? $gettext('Could not create calendar')
                : $gettext('Could not create address book')
          })
          return null
        }
        targetUrl = created
      }
      if (!targetUrl) return null

      const counts: ImportCounts = {
        kind: prepared.kind,
        created: 0,
        exists: 0,
        failed: 0,
        targetUrl
      }

      const contents =
        prepared.kind === 'calendar'
          ? prepared.items.map((item) => (item as IcsImportItem).ics)
          : prepared.items.map((item) => (item as VcardImportItem).vcard)
      const bulk =
        prepared.kind === 'calendar'
          ? await importEventsBulk(targetUrl, contents)
          : await importContactsBulk(targetUrl, contents)
      if (bulk) {
        return {
          kind: prepared.kind,
          created: bulk.created,
          exists: bulk.exists,
          failed: bulk.failed,
          targetUrl
        }
      }

      for (const item of prepared.items) {
        const result =
          prepared.kind === 'calendar'
            ? await importEventIcs(targetUrl, item.uid, (item as IcsImportItem).ics)
            : await importContactVcard(targetUrl, item.uid, (item as VcardImportItem).vcard)
        if (result === 'created') counts.created++
        else if (result === 'exists') counts.exists++
        else counts.failed++
      }

      return counts
    } finally {
      importBusy.value = false
    }
  }

  function reportImport(counts: ImportCounts, hint?: string): void {
    const { title, status } = summariseImport(counts.kind, counts, { $gettext, $ngettext })
    if (status === 'error') showErrorMessage({ title, desc: hint })
    else showMessage({ title, desc: hint })
  }

  async function importInto(
    prepared: PreparedImport,
    selection: ImportSelection,
    opts?: { hint?: string }
  ): Promise<ImportCounts | null> {
    const counts = await runImport(prepared, selection)
    if (counts) reportImport(counts, opts?.hint)
    return counts
  }

  return {
    importBusy,
    prepareImport,
    loadTargets,
    createImportTarget,
    runImport,
    reportImport,
    importInto
  }
}
