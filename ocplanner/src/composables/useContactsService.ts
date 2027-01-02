import { ref, computed, type Ref } from 'vue'
import { JmapError, jmapAccountId, jmapCall, jmapDownload, jmapGetState, jmapUpload } from '../jmap/client'
import { jmapGetObjects, jmapQueryIds } from '../jmap/query'
import {
  applyJscardPatchToRaw,
  contactToJscardCreate,
  contactToJscardPatch,
  jscardToContact,
  stripParsedCardForCreate,
  type JmapObject
} from '../jmap/jscontact'
import { cacheRead, cacheWrite } from './offlineCache'
import { createJmapCollection } from './useCalendarService'
import type { AddressBook, Contact } from '../types'

export {
  safePhotoSrc,
  escapeVcardText,
  unescapeVcardText,
  parseVcard,
  buildVcard,
  patchVcard
} from '../vcard/vcard'

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function loadPhoto(blobId: string, mediaType: string): Promise<string | undefined> {
  try {
    const resp = await jmapDownload(blobId, 'photo', mediaType)
    if (!resp.ok) return undefined
    const buffer = await resp.arrayBuffer()
    const type = resp.headers.get('Content-Type') || mediaType || 'image/jpeg'
    return `data:${type};base64,${arrayBufferToBase64(buffer)}`
  } catch {
    return undefined
  }
}

export function useContactsService() {
  const addressBooks: Ref<AddressBook[]> = ref([])
  const contacts: Ref<Contact[]> = ref([])
  const error: Ref<string | null> = ref(null)
  const searchQuery = ref('')

  interface ContactsCache {
    books: AddressBook[]
    bookUrl: string
    contacts: Contact[]
  }

  const cached = cacheRead<ContactsCache>('contacts')
  let activeBookUrl = ''
  if (cached) {
    if (Array.isArray(cached.books)) addressBooks.value = cached.books
    if (Array.isArray(cached.contacts)) contacts.value = cached.contacts
    activeBookUrl = typeof cached.bookUrl === 'string' ? cached.bookUrl : ''
  }
  const hydratedBookUrl = ref(activeBookUrl)

  function persistCache(): void {
    cacheWrite<ContactsCache>('contacts', {
      books: addressBooks.value,
      bookUrl: activeBookUrl,
      contacts: contacts.value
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

  const sortedContacts = computed(() =>
    contacts.value.slice().sort((a, b) => a.displayName.localeCompare(b.displayName))
  )

  const filteredContacts = computed(() => {
    const q = searchQuery.value.toLowerCase().trim()
    if (!q) return sortedContacts.value
    return sortedContacts.value.filter(
      (c) =>
        c.displayName.toLowerCase().includes(q) ||
        c.firstName.toLowerCase().includes(q) ||
        c.lastName.toLowerCase().includes(q) ||
        c.organization.toLowerCase().includes(q) ||
        c.emails.some((e) => e.value.toLowerCase().includes(q)) ||
        c.phones.some((p) => p.value.includes(q))
    )
  })

  async function fetchAddressBooks(): Promise<AddressBook[]> {
    beginOperation()
    try {
      const accountId = await jmapAccountId()
      const response = await jmapCall('AddressBook/get', {
        accountId,
        properties: ['id', 'name', 'description', 'sortOrder', 'isDefault', 'myRights']
      })
      const list = Array.isArray(response.list)
        ? response.list.filter((entry): entry is JmapObject => !!entry && typeof entry === 'object')
        : []
      const books: AddressBook[] = list.map((entry) => ({
        url: String(entry.id || ''),
        displayName: typeof entry.name === 'string' && entry.name ? entry.name : 'Contacts',
        description: typeof entry.description === 'string' ? entry.description : '',
        ctag: String(response.state ?? '')
      }))
      if (books.length === 0) {
        const createdId = await createJmapCollection('addressbook', 'Contacts')
        books.push({ url: createdId, displayName: 'Contacts', description: '', ctag: '' })
      }
      addressBooks.value = books
      persistCache()
      return books
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      console.error('[planner] fetchAddressBooks error:', err)
      return []
    } finally {
      endOperation()
    }
  }

  async function fetchContacts(addressBookId: string): Promise<Contact[]> {
    beginOperation()
    try {
      const ids = await jmapQueryIds('ContactCard/query', {
        filter: { inAddressBook: addressBookId }
      })
      const objects = await jmapGetObjects('ContactCard/get', ids)
      const parsed: Contact[] = []
      for (const object of objects) {
        try {
          const contact = await jscardToContact(object, { loadPhoto })
          contact.href = contact.jmapId
          parsed.push(contact)
        } catch {
          /* skip malformed */
        }
      }
      contacts.value = parsed
      activeBookUrl = addressBookId
      hydratedBookUrl.value = addressBookId
      persistCache()
      return parsed
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return []
    } finally {
      endOperation()
    }
  }

  async function createContact(
    addressBookId: string,
    contact: Omit<Contact, 'rawVcard' | 'href' | 'etag'>
  ): Promise<Contact | null> {
    try {
      const accountId = await jmapAccountId()
      const card = contactToJscardCreate(contact as Contact, addressBookId)
      const response = await jmapCall('ContactCard/set', {
        accountId,
        create: { c: card }
      })
      const created = response.created as Record<string, Record<string, unknown>> | undefined
      if (!created?.c?.id) {
        const notCreated = response.notCreated as Record<string, Record<string, unknown>> | undefined
        const fail = notCreated?.c
        throw new Error(String(fail?.description || fail?.type || 'Create contact failed'))
      }
      const jmapId = String(created.c.id)
      const saved: Contact = {
        ...(contact as Contact),
        rawJcard: card,
        href: jmapId,
        jmapId
      }
      contacts.value.push(saved)
      activeBookUrl = addressBookId
      hydratedBookUrl.value = addressBookId
      persistCache()
      return saved
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return null
    }
  }

  async function importContactVcard(
    addressBookId: string,
    uid: string,
    vcard: string
  ): Promise<'created' | 'exists' | 'failed'> {
    try {
      const accountId = await jmapAccountId()
      const normalized = vcard.replace(/\r?\n/g, '\r\n')
      const payload = normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`
      const blobId = await jmapUpload(payload, 'text/vcard; charset=utf-8')
      const parseResponse = await jmapCall('ContactCard/parse', { accountId, blobIds: [blobId] })
      const parsedMap =
        parseResponse.parsed && typeof parseResponse.parsed === 'object'
          ? (parseResponse.parsed as Record<string, unknown>)
          : {}
      const list = Array.isArray(parsedMap[blobId])
        ? (parsedMap[blobId] as Array<Record<string, unknown>>)
        : []
      const first = list[0]
      if (!first) return 'failed'
      const card = stripParsedCardForCreate(first, addressBookId)
      if (!card.uid) card.uid = uid
      const response = await jmapCall('ContactCard/set', {
        accountId,
        create: { c: card }
      })
      const created = response.created as Record<string, Record<string, unknown>> | undefined
      if (created?.c?.id) return 'created'
      const notCreated = response.notCreated as Record<string, Record<string, unknown>> | undefined
      const fail = notCreated?.c
      if (fail && /duplicate|already|uid|exists/i.test(`${fail.type} ${fail.description}`)) return 'exists'
      return 'failed'
    } catch (err) {
      if (err instanceof JmapError && /duplicate|already exists|uid/i.test(`${err.message} ${err.detail || ''}`)) {
        return 'exists'
      }
      console.warn('[planner] Import contact failed:', uid, err)
      return 'failed'
    }
  }

  function importContactsBulk(
    addressBookId?: string,
    items?: string[]
  ): Promise<{ created: number; exists: number; failed: number } | null> {
    void addressBookId
    void items
    return Promise.resolve(null)
  }

  async function updateContact(contact: Contact): Promise<boolean> {
    try {
      const targetId = contact.jmapId || contact.href
      if (!targetId) throw new Error('Contact has no JMAP id')
      const accountId = await jmapAccountId()
      const patch = contactToJscardPatch(contact)
      const response = await jmapCall('ContactCard/set', {
        accountId,
        update: { [targetId]: patch }
      })
      const updated = response.updated as Record<string, unknown> | undefined
      if (!updated || !(targetId in updated)) {
        const notUpdated = response.notUpdated as Record<string, Record<string, unknown>> | undefined
        const fail = notUpdated?.[targetId]
        throw new Error(String(fail?.description || fail?.type || 'Update contact failed'))
      }
      const idx = contacts.value.findIndex((c) => c.id === contact.id)
      const next: Contact = {
        ...contact,
        rawJcard: applyJscardPatchToRaw(contact.rawJcard, patch),
        href: targetId,
        jmapId: targetId
      }
      if (idx !== -1) contacts.value[idx] = next
      persistCache()
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  async function deleteContact(contact: Contact): Promise<boolean> {
    try {
      const targetId = contact.jmapId || contact.href
      if (!targetId) throw new Error('Contact has no JMAP id')
      const accountId = await jmapAccountId()
      const response = await jmapCall('ContactCard/set', {
        accountId,
        destroy: [targetId]
      })
      const destroyed = Array.isArray(response.destroyed) ? response.destroyed.map(String) : []
      if (!destroyed.includes(targetId)) {
        const notDestroyed = response.notDestroyed as Record<string, Record<string, unknown>> | undefined
        const fail = notDestroyed?.[targetId]
        if (fail && fail.type !== 'notFound') {
          throw new Error(String(fail.description || fail.type || 'Delete contact failed'))
        }
      }
      contacts.value = contacts.value.filter((c) => c.id !== contact.id)
      persistCache()
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  function contactState(): Promise<string> {
    return jmapGetState('ContactCard')
  }

  return {
    addressBooks,
    contacts,
    hydratedBookUrl,
    filteredContacts,
    loading,
    error,
    searchQuery,
    fetchAddressBooks,
    fetchContacts,
    createContact,
    importContactVcard,
    importContactsBulk,
    updateContact,
    deleteContact,
    contactState
  }
}
