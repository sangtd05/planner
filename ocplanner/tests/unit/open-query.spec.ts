// @vitest-environment happy-dom
/**
 * `?open=<href>` deep links (reminder / notification clicks) and the
 * settings-backed contact list helpers.
 */
import { describe, expect, it } from 'vitest'
import { openQueryHref, sameResourceHref } from '../../src/setup/openQuery'
import {
  contactListLabel,
  contactSortKey,
  sortContactsForDisplay
} from '../../src/settings/contactList'
import {
  existingCollectionUrl,
  preferredCollectionUrl
} from '../../src/settings/collectionDefaults'
import type { Contact } from '../../src/types'

function contact(partial: Partial<Contact>): Contact {
  return {
    id: 'id',
    displayName: 'Name',
    firstName: '',
    lastName: '',
    emails: [],
    phones: [],
    addresses: [],
    organization: '',
    title: '',
    notes: '',
    ...partial
  }
}

describe('open query', () => {
  it('reads the open href from the route query', () => {
    expect(openQueryHref({ open: 'https://cloud.example/dav/cal/u/cal/a.ics' })).toBe(
      'https://cloud.example/dav/cal/u/cal/a.ics'
    )
    expect(openQueryHref({ open: '  ' })).toBeNull()
    expect(openQueryHref({})).toBeNull()
    expect(openQueryHref(undefined)).toBeNull()
    expect(openQueryHref({ open: ['first.ics', 'second.ics'] })).toBe('first.ics')
    expect(openQueryHref({ open: 42 })).toBeNull()
  })

  it('matches the same resource across hosts and path prefixes', () => {
    const stored = 'https://cloud.example/dav/cal/user-1/personal/meeting-1.ics'

    expect(sameResourceHref(stored, stored)).toBe(true)
    // Different origin (proxy rename) — the path and file name still identify it.
    expect(
      sameResourceHref(stored, 'https://other.example/dav/cal/user-1/personal/meeting-1.ics')
    ).toBe(true)
    // Only the file name (root-relative href from a notification payload).
    expect(sameResourceHref(stored, 'meeting-1.ics')).toBe(true)
    // Trailing slash differences are irrelevant.
    expect(sameResourceHref(stored, `${stored}/`)).toBe(true)
  })

  it('does not match another resource', () => {
    const stored = 'https://cloud.example/dav/cal/user-1/personal/meeting-1.ics'
    expect(sameResourceHref(stored, 'https://cloud.example/dav/cal/user-1/personal/other.ics')).toBe(
      false
    )
    expect(sameResourceHref(undefined, stored)).toBe(false)
    expect(sameResourceHref(stored, null)).toBe(false)
  })
})

describe('contact list from settings', () => {
  const ada = contact({
    id: 'ada',
    displayName: 'Ada Lovelace',
    firstName: 'Ada',
    lastName: 'Lovelace'
  })
  const grace = contact({
    id: 'grace',
    displayName: 'Grace Hopper',
    firstName: 'Grace',
    lastName: 'Hopper'
  })
  const zoe = contact({ id: 'zoe', displayName: 'Zoe Adams', firstName: 'Zoe', lastName: 'Adams' })

  it('contacts sorted by firstName', () => {
    expect(sortContactsForDisplay([ada, grace, zoe], 'firstName').map((c) => c.firstName)).toEqual([
      'Ada',
      'Grace',
      'Zoe'
    ])
    // By last name the middle entry moves.
    expect(sortContactsForDisplay([ada, grace, zoe], 'lastName').map((c) => c.lastName)).toEqual([
      'Adams',
      'Hopper',
      'Lovelace'
    ])
  })

  it('sorts case-insensitively and falls back to the display name', () => {
    const lower = contact({ id: 'l', displayName: 'zoe', firstName: 'zoe', lastName: 'zoe' })
    expect(sortContactsForDisplay([lower, ada], 'firstName').map((c) => c.id)).toEqual(['ada', 'l'])
    const nameless = contact({ id: 'n', displayName: 'Mallory', firstName: '', lastName: '' })
    expect(contactSortKey(nameless, 'firstName')).toBe('Mallory')
  })

  it('sorts by organization, then by last name, with unorganised contacts last', () => {
    const acmeAdams = contact({
      id: 'acme-adams',
      displayName: 'Zoe Adams',
      firstName: 'Zoe',
      lastName: 'Adams',
      organization: 'Acme'
    })
    const acmeLovelace = contact({
      id: 'acme-lovelace',
      displayName: 'Ada Lovelace',
      firstName: 'Ada',
      lastName: 'Lovelace',
      organization: 'Acme'
    })
    const globex = contact({
      id: 'globex',
      displayName: 'Grace Hopper',
      firstName: 'Grace',
      lastName: 'Hopper',
      organization: 'Globex'
    })
    const noOrg = contact({
      id: 'none',
      displayName: 'Alan Turing',
      firstName: 'Alan',
      lastName: 'Turing'
    })

    const result = sortContactsForDisplay([noOrg, globex, acmeLovelace, acmeAdams], 'organization')
    expect(result.map((c) => c.id)).toEqual(['acme-adams', 'acme-lovelace', 'globex', 'none'])
    expect(contactSortKey(acmeAdams, 'organization')).toBe('Acme')
    expect(contactSortKey(noOrg, 'organization')).toBe('')
  })

  it('display order only changes the label, never the stored name', () => {
    expect(contactListLabel(ada, 'firstLast')).toBe('Ada Lovelace')
    expect(contactListLabel(ada, 'lastFirst')).toBe('Lovelace, Ada')
    // No first/last name → the stored display name is shown unchanged.
    const single = contact({ id: 's', displayName: 'ACME Support', firstName: '', lastName: '' })
    expect(contactListLabel(single, 'lastFirst')).toBe('ACME Support')
    // The objects themselves are untouched.
    expect(ada.displayName).toBe('Ada Lovelace')
  })

  it('prefers the configured collection only while it still exists', () => {
    const collections = [{ url: '/dav/cal/u/a/' }, { url: '/dav/cal/u/b/' }]

    expect(preferredCollectionUrl('/dav/cal/u/b/', collections)).toBe('/dav/cal/u/b/')
    // Deleted/shared-away collection → first one, never a dead URL.
    expect(preferredCollectionUrl('/dav/cal/u/gone/', collections)).toBe('/dav/cal/u/a/')
    expect(preferredCollectionUrl(undefined, collections)).toBe('/dav/cal/u/a/')
    expect(existingCollectionUrl('/dav/cal/u/gone/', collections)).toBe('')
    // Trailing slashes are not significant.
    expect(existingCollectionUrl('/dav/cal/u/a', collections)).toBe('/dav/cal/u/a/')
    expect(preferredCollectionUrl(undefined, [])).toBe('')
  })
})
