import { afterEach, describe, expect, it, vi } from 'vitest'

const authState = vi.hoisted(() => ({ accessToken: 'test-token' }))

vi.mock('@opencloud-eu/web-pkg', () => ({
  useAuthStore: () => ({ accessToken: authState.accessToken })
}))

afterEach(() => {
  vi.unstubAllGlobals()
  authState.accessToken = 'test-token'
})

import {
  escapeXml,
  formatIfMatch,
  useCalendarService
} from '../../src/composables/useCalendarService'
import { safePhotoSrc, useContactsService } from '../../src/composables/useContactsService'
import type { CalendarEvent } from '../../src/types'
import type { Contact } from '../../src/types'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function xmlResponse(body: string): Response {
  return new Response(body, {
    status: 207,
    headers: { 'Content-Type': 'application/xml' }
  })
}

/** Returns a fetch mock that handles DAV init for a given service and delegates
 *  any further requests to `handleRequest`. */
function makeCalDAVFetchMock(
  handleRequest: (url: string, init: RequestInit) => Response | Promise<Response>
): ReturnType<typeof vi.fn> {
  return vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const requestUrl = String(url)
    const method = init?.method ?? 'GET'

    // CalDAV principal discovery
    if (method === 'PROPFIND' && requestUrl.endsWith('/dav/cal/')) {
      return xmlResponse(`<?xml version="1.0"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response>
            <d:href>/dav/cal/</d:href>
            <d:propstat>
              <d:prop>
                <d:current-user-principal>
                  <d:href>/dav/cal/user-1/</d:href>
                </d:current-user-principal>
              </d:prop>
            </d:propstat>
          </d:response>
        </d:multistatus>`)
    }

    if (method === 'PROPFIND' && requestUrl.endsWith('/dav/cal/user-1/')) {
      return xmlResponse(`<?xml version="1.0"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response>
            <d:href>/dav/cal/user-1/</d:href>
            <d:propstat><d:prop><d:displayname>User</d:displayname></d:prop></d:propstat>
          </d:response>
        </d:multistatus>`)
    }

    return handleRequest(requestUrl, init)
  })
}

function makeCardDAVFetchMock(
  handleRequest: (url: string, init: RequestInit) => Response | Promise<Response>
): ReturnType<typeof vi.fn> {
  return vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const requestUrl = String(url)
    const method = init?.method ?? 'GET'

    // CardDAV principal discovery
    if (method === 'PROPFIND' && requestUrl.endsWith('/dav/card/')) {
      return xmlResponse(`<?xml version="1.0"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response>
            <d:href>/dav/card/</d:href>
            <d:propstat>
              <d:prop>
                <d:current-user-principal>
                  <d:href>/dav/card/user-1/</d:href>
                </d:current-user-principal>
              </d:prop>
            </d:propstat>
          </d:response>
        </d:multistatus>`)
    }

    if (method === 'PROPFIND' && requestUrl.endsWith('/dav/card/user-1/')) {
      return xmlResponse(`<?xml version="1.0"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response>
            <d:href>/dav/card/user-1/</d:href>
            <d:propstat><d:prop><d:displayname>User</d:displayname></d:prop></d:propstat>
          </d:response>
        </d:multistatus>`)
    }

    return handleRequest(requestUrl, init)
  })
}

// ---------------------------------------------------------------------------
// escapeXml
// ---------------------------------------------------------------------------

describe('escapeXml', () => {
  it('escapes all five XML special characters', () => {
    expect(escapeXml('<script>')).toBe('&lt;script&gt;')
    expect(escapeXml('"quoted"')).toBe('&quot;quoted&quot;')
    expect(escapeXml("it's")).toBe('it&#39;s')
    expect(escapeXml('a & b')).toBe('a &amp; b')
  })

  it('escapes & first so it is not double-escaped (input &<>"\')', () => {
    expect(escapeXml('&<>"\'')).toBe('&amp;&lt;&gt;&quot;&#39;')
  })

  it('leaves plain text unchanged', () => {
    expect(escapeXml('My Calendar')).toBe('My Calendar')
  })
})

// ---------------------------------------------------------------------------
// safePhotoSrc — render gate for untrusted (imported) contact photos
// ---------------------------------------------------------------------------

describe('safePhotoSrc', () => {
  it('allows base64 raster data URIs', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo='
    expect(safePhotoSrc(png)).toBe(png)
    expect(safePhotoSrc('data:image/jpeg;base64,/9j/4AAQ')).toBe('data:image/jpeg;base64,/9j/4AAQ')
    expect(safePhotoSrc('data:image/webp;base64,UklGRg==')).toBe('data:image/webp;base64,UklGRg==')
    expect(safePhotoSrc('data:image/gif;base64,R0lGOD==')).toBe('data:image/gif;base64,R0lGOD==')
  })

  it('rejects remote http(s) photo URLs (beacon/privacy leak)', () => {
    expect(safePhotoSrc('http://evil.example/beacon.gif')).toBe('')
    expect(safePhotoSrc('https://tracker.example/p.png')).toBe('')
  })

  it('rejects SVG and non-image data URIs', () => {
    expect(safePhotoSrc('data:image/svg+xml;base64,PHN2Zz4=')).toBe('')
    expect(safePhotoSrc('data:text/html;base64,PGgxPg==')).toBe('')
  })

  it('rejects empty/null/undefined', () => {
    expect(safePhotoSrc('')).toBe('')
    expect(safePhotoSrc(null)).toBe('')
    expect(safePhotoSrc(undefined)).toBe('')
  })
})

// ---------------------------------------------------------------------------
// DELETE If-Match — Calendar
// ---------------------------------------------------------------------------
