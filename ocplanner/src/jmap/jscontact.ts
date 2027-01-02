import type { Contact, ContactAddress } from '../types'

export type JmapObject = Record<string, unknown>

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function contextType(obj: JmapObject | undefined): string {
  const contexts =
    obj && obj.contexts && typeof obj.contexts === 'object'
      ? (obj.contexts as Record<string, unknown>)
      : {}
  if (contexts.work === true) return 'work'
  if (contexts.private === true || contexts.home === true) return 'home'
  if (contexts.other === true) return 'other'
  if (typeof obj?.label === 'string') {
    const label = obj.label.toLowerCase()
    if (label === 'work' || label === 'home' || label === 'other') return label
  }
  return 'other'
}

function contextMap(type: string): Record<string, boolean> | undefined {
  if (type === 'work') return { work: true }
  if (type === 'home') return { private: true }
  if (type === 'other') return { other: true }
  return undefined
}

function phoneType(phone: JmapObject): string {
  const features =
    phone.features && typeof phone.features === 'object'
      ? (phone.features as Record<string, unknown>)
      : {}
  if (features.mobile === true) return 'cell'
  if (features.fax === true) return 'fax'
  return contextType(phone)
}

function addressFromJscard(address: JmapObject): Omit<ContactAddress, 'type'> {
  const result = { street: '', city: '', region: '', postalCode: '', country: '' }
  if (typeof address.street === 'string') result.street = address.street
  if (typeof address.locality === 'string') result.city = address.locality
  if (typeof address.region === 'string') result.region = address.region
  if (typeof address.postcode === 'string') result.postalCode = address.postcode
  if (typeof address.country === 'string') result.country = address.country
  if (Array.isArray(address.components)) {
    const parts = address.components
      .filter((entry): entry is JmapObject => !!entry && typeof entry === 'object')
      .map((entry) => ({
        kind: typeof entry.kind === 'string' ? entry.kind : '',
        value: typeof entry.value === 'string' ? entry.value : ''
      }))
      .filter((entry) => entry.value)
    const streetParts = parts
      .filter((entry) => ['building', 'floor', 'apartment', 'room', 'number', 'name', 'block'].includes(entry.kind))
      .map((entry) => entry.value)
    if (!result.street && streetParts.length > 0) result.street = streetParts.join(' ')
    for (const part of parts) {
      if (part.kind === 'locality' && !result.city) result.city = part.value
      else if (part.kind === 'region' && !result.region) result.region = part.value
      else if (part.kind === 'postcode' && !result.postalCode) result.postalCode = part.value
      else if (part.kind === 'country' && !result.country) result.country = part.value
    }
    if (!result.street && !result.city && !result.region && !result.postalCode && !result.country) {
      const full = typeof address.full === 'string' ? address.full : parts.map((p) => p.value).join(', ')
      if (full) result.street = full
    }
  } else if (!result.street && typeof address.full === 'string' && address.full) {
    result.street = address.full
  }
  return result
}

function birthdayFromJscard(card: JmapObject): string | undefined {
  const anniversaries =
    card.anniversaries && typeof card.anniversaries === 'object'
      ? (card.anniversaries as Record<string, JmapObject>)
      : {}
  for (const entry of Object.values(anniversaries)) {
    if (!entry || entry.kind !== 'birth') continue
    const date = entry.date
    if (typeof date === 'string') return date.slice(0, 10)
    if (!date || typeof date !== 'object') continue
    const obj = date as JmapObject
    if (typeof obj.utc === 'string') return obj.utc.slice(0, 10)
    const year = typeof obj.year === 'number' ? obj.year : undefined
    const month = typeof obj.month === 'number' ? obj.month : undefined
    const day = typeof obj.day === 'number' ? obj.day : undefined
    if (month && day) {
      return year ? `${year}-${pad(month)}-${pad(day)}` : `--${pad(month)}-${pad(day)}`
    }
  }
  return undefined
}

function birthdayToJscard(birthday: string): JmapObject | undefined {
  const yearless = /^--(\d{2})-(\d{2})$/.exec(birthday)
  if (yearless) {
    return {
      '@type': 'Anniversary',
      kind: 'birth',
      date: { '@type': 'PartialDate', month: Number(yearless[1]), day: Number(yearless[2]) }
    }
  }
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday)
  if (full) {
    return {
      '@type': 'Anniversary',
      kind: 'birth',
      date: {
        '@type': 'PartialDate',
        year: Number(full[1]),
        month: Number(full[2]),
        day: Number(full[3])
      }
    }
  }
  return undefined
}

export async function jscardToContact(
  card: JmapObject,
  opts: { loadPhoto?: (blobId: string, mediaType: string) => Promise<string | undefined> } = {}
): Promise<Contact> {
  const uid = typeof card.uid === 'string' && card.uid ? card.uid : String(card.id || '')
  const name =
    card.name && typeof card.name === 'object' ? (card.name as JmapObject) : {}
  const components = Array.isArray(name.components)
    ? name.components.filter((entry): entry is JmapObject => !!entry && typeof entry === 'object')
    : []
  const firstName = components
    .filter((entry) => entry.kind === 'given' || entry.kind === 'middle' || entry.kind === 'additional')
    .map((entry) => (typeof entry.value === 'string' ? entry.value : ''))
    .filter(Boolean)
    .join(' ')
  const lastName = components
    .filter((entry) => entry.kind === 'surname' || entry.kind === 'surname2')
    .map((entry) => (typeof entry.value === 'string' ? entry.value : ''))
    .filter(Boolean)
    .join(' ')
  const displayName =
    (typeof name.full === 'string' && name.full.trim()) ||
    [firstName, lastName].filter(Boolean).join(' ') ||
    'Unnamed'

  const emailsObj =
    card.emails && typeof card.emails === 'object' ? (card.emails as Record<string, JmapObject>) : {}
  const emails = Object.values(emailsObj)
    .filter((entry) => entry && typeof entry.address === 'string' && entry.address.trim())
    .map((entry) => ({
      type: contextType(entry),
      value: String(entry.address).trim()
    }))

  const phonesObj =
    card.phones && typeof card.phones === 'object' ? (card.phones as Record<string, JmapObject>) : {}
  const phones = Object.values(phonesObj)
    .filter((entry) => entry && typeof entry.number === 'string' && entry.number.trim())
    .map((entry) => ({
      type: phoneType(entry),
      value: String(entry.number).trim()
    }))

  const addressesObj =
    card.addresses && typeof card.addresses === 'object'
      ? (card.addresses as Record<string, JmapObject>)
      : {}
  const addresses: ContactAddress[] = Object.values(addressesObj)
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({ type: contextType(entry), ...addressFromJscard(entry) }))

  const orgsObj =
    card.organizations && typeof card.organizations === 'object'
      ? (card.organizations as Record<string, JmapObject>)
      : {}
  const firstOrg = Object.values(orgsObj).find((entry) => entry && typeof entry.name === 'string')
  const organization = firstOrg ? String(firstOrg.name) : ''

  const titlesObj =
    card.titles && typeof card.titles === 'object'
      ? (card.titles as Record<string, JmapObject>)
      : {}
  const firstTitle = Object.values(titlesObj).find((entry) => entry && typeof entry.name === 'string')
  const title = firstTitle ? String(firstTitle.name) : ''

  const notesObj =
    card.notes && typeof card.notes === 'object' ? (card.notes as Record<string, JmapObject>) : {}
  const notes = Object.values(notesObj)
    .map((entry) => (entry && typeof entry.note === 'string' ? entry.note : ''))
    .filter(Boolean)
    .join('\n')

  const keywordsObj =
    card.keywords && typeof card.keywords === 'object'
      ? (card.keywords as Record<string, unknown>)
      : {}
  const categories = Object.keys(keywordsObj).filter((key) => keywordsObj[key] === true)

  let photo: string | undefined
  const mediaObj =
    card.media && typeof card.media === 'object' ? (card.media as Record<string, JmapObject>) : {}
  for (const media of Object.values(mediaObj)) {
    if (!media || media.kind !== 'photo') continue
    const mediaType =
      typeof media.mediaType === 'string' && media.mediaType ? media.mediaType : 'image/jpeg'
    if (typeof media.uri === 'string' && media.uri) {
      photo = media.uri
      break
    }
    if (typeof media.blobId === 'string' && media.blobId && opts.loadPhoto) {
      photo = await opts.loadPhoto(media.blobId, mediaType)
      if (photo) break
    }
  }

  return {
    id: uid || String(card.id || ''),
    displayName,
    firstName,
    lastName,
    emails,
    phones,
    addresses,
    organization,
    title,
    notes,
    photo,
    categories: categories.length > 0 ? categories : undefined,
    birthday: birthdayFromJscard(card),
    href: String(card.id || ''),
    jmapId: String(card.id || ''),
    rawJcard: JSON.parse(JSON.stringify(card)) as Record<string, unknown>
  }
}

function photoMediaType(photo: string): string {
  const match = /^data:(image\/[a-z0-9.+-]+)/i.exec(photo)
  if (match) return match[1].toLowerCase()
  if (/\.png($|\?)/i.test(photo)) return 'image/png'
  if (/\.gif($|\?)/i.test(photo)) return 'image/gif'
  if (/\.webp($|\?)/i.test(photo)) return 'image/webp'
  return 'image/jpeg'
}

function buildManagedFields(contact: Contact): JmapObject {
  const components: JmapObject[] = []
  if (contact.lastName) components.push({ kind: 'surname', value: contact.lastName })
  if (contact.firstName) components.push({ kind: 'given', value: contact.firstName })

  const emails: Record<string, JmapObject> = {}
  contact.emails
    .filter((entry) => entry.value.trim())
    .forEach((entry, index) => {
      const obj: JmapObject = { address: entry.value.trim() }
      const contexts = contextMap(entry.type)
      if (contexts) obj.contexts = contexts
      else if (entry.type && entry.type !== 'other') obj.label = entry.type
      else obj.contexts = { other: true }
      obj.pref = index + 1
      emails[`e${index + 1}`] = obj
    })

  const phones: Record<string, JmapObject> = {}
  contact.phones
    .filter((entry) => entry.value.trim())
    .forEach((entry, index) => {
      const obj: JmapObject = { number: entry.value.trim() }
      if (entry.type === 'cell') obj.features = { mobile: true }
      else if (entry.type === 'fax') obj.features = { fax: true }
      else {
        const contexts = contextMap(entry.type)
        if (contexts) obj.contexts = contexts
        else obj.contexts = { other: true }
      }
      obj.pref = index + 1
      phones[`p${index + 1}`] = obj
    })

  const addresses: Record<string, JmapObject> = {}
  contact.addresses
    .filter((entry) => entry.street || entry.city || entry.region || entry.postalCode || entry.country)
    .forEach((entry, index) => {
      const obj: JmapObject = {}
      const contexts = contextMap(entry.type)
      if (contexts) obj.contexts = contexts
      else obj.contexts = { other: true }
      if (entry.street) obj.street = entry.street
      if (entry.city) obj.locality = entry.city
      if (entry.region) obj.region = entry.region
      if (entry.postalCode) obj.postcode = entry.postalCode
      if (entry.country) obj.country = entry.country
      addresses[`a${index + 1}`] = obj
    })

  const raw = contact.rawJcard || {}
  const fields: JmapObject = {
    name: {
      full: contact.displayName,
      ...(components.length > 0 ? { components } : {})
    },
    emails: Object.keys(emails).length > 0 ? emails : null,
    phones: Object.keys(phones).length > 0 ? phones : null,
    addresses: Object.keys(addresses).length > 0 ? addresses : null
  }

  if (contact.organization) {
    const existing =
      raw.organizations && typeof raw.organizations === 'object'
        ? JSON.parse(JSON.stringify(raw.organizations))
        : {}
    const existingKeys = Object.keys(existing as Record<string, unknown>)
    const key = existingKeys[0] || 'o1'
    const org = (existing as Record<string, JmapObject>)[key] || {}
    org.name = contact.organization
    ;(existing as Record<string, JmapObject>)[key] = org
    fields.organizations = existing
  } else {
    fields.organizations = null
  }

  if (contact.title) {
    const existing =
      raw.titles && typeof raw.titles === 'object' ? JSON.parse(JSON.stringify(raw.titles)) : {}
    const existingKeys = Object.keys(existing as Record<string, unknown>)
    const key = existingKeys[0] || 't1'
    const title = (existing as Record<string, JmapObject>)[key] || { kind: 'title' }
    title.name = contact.title
    ;(existing as Record<string, JmapObject>)[key] = title
    fields.titles = existing
  } else {
    fields.titles = null
  }

  if (contact.notes) {
    const existing =
      raw.notes && typeof raw.notes === 'object' ? JSON.parse(JSON.stringify(raw.notes)) : {}
    const existingKeys = Object.keys(existing as Record<string, unknown>)
    const key = existingKeys[0] || 'n1'
    ;(existing as Record<string, JmapObject>)[key] = { note: contact.notes }
    fields.notes = existing
  } else {
    fields.notes = null
  }

  const anniversaries =
    raw.anniversaries && typeof raw.anniversaries === 'object'
      ? (JSON.parse(JSON.stringify(raw.anniversaries)) as Record<string, JmapObject>)
      : {}
  let birthKey = ''
  for (const [key, entry] of Object.entries(anniversaries)) {
    if (entry && typeof entry === 'object' && entry.kind === 'birth') {
      birthKey = key
      delete anniversaries[key]
    }
  }
  if (contact.birthday) {
    const birthday = birthdayToJscard(contact.birthday)
    if (birthday) anniversaries[birthKey || 'b1'] = birthday
  }
  fields.anniversaries = Object.keys(anniversaries).length > 0 ? anniversaries : null

  if (contact.categories && contact.categories.length > 0) {
    fields.keywords = Object.fromEntries(contact.categories.map((category) => [category, true]))
  } else {
    fields.keywords = null
  }

  const media =
    raw.media && typeof raw.media === 'object'
      ? (JSON.parse(JSON.stringify(raw.media)) as Record<string, JmapObject>)
      : {}
  let photoKey = ''
  for (const [key, entry] of Object.entries(media)) {
    if (entry && typeof entry === 'object' && entry.kind === 'photo') {
      photoKey = key
      delete media[key]
    }
  }
  if (contact.photo) {
    media[photoKey || 'm1'] = {
      kind: 'photo',
      uri: contact.photo,
      mediaType: photoMediaType(contact.photo)
    }
  }
  fields.media = Object.keys(media).length > 0 ? media : null

  return fields
}

export function contactToJscardCreate(contact: Contact, addressBookId: string): JmapObject {
  const fields = buildManagedFields(contact)
  const card: JmapObject = {
    '@type': 'Card',
    uid: contact.id,
    addressBookIds: { [addressBookId]: true }
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null && value !== undefined) card[key] = value
  }
  return card
}

export function contactToJscardPatch(contact: Contact): JmapObject {
  return buildManagedFields(contact)
}

export function applyJscardPatchToRaw(raw: Record<string, unknown> | undefined, patch: JmapObject): Record<string, unknown> {
  const next = raw ? (JSON.parse(JSON.stringify(raw)) as Record<string, unknown>) : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key]
    else next[key] = JSON.parse(JSON.stringify(value))
  }
  return next
}

export function stripParsedCardForCreate(card: JmapObject, addressBookId: string): JmapObject {
  const copy = JSON.parse(JSON.stringify(card)) as JmapObject
  delete copy.id
  delete copy.version
  delete copy.vCard
  delete copy.vcard
  delete copy.addressBookIds
  copy['@type'] = copy['@type'] || 'Card'
  copy.addressBookIds = { [addressBookId]: true }
  return copy
}
