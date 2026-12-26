import { describe, expect, it } from 'vitest'
import { extractTaskLinks, splitTaskLinks } from '../../src/composables/taskLinks'

describe('task description links', () => {
  it('extracts http, https and www links, trims punctuation and deduplicates', () => {
    const text =
      'Xem https://example.com/a?b=1, rồi www.cloud.sangtd.net/planner. Lặp lại https://example.com/a?b=1 (ví dụ https://vi.wikipedia.org/wiki/Việt_Nam).'
    const links = extractTaskLinks(text)
    expect(links).toEqual([
      { href: 'https://example.com/a?b=1', label: 'https://example.com/a?b=1' },
      { href: 'https://www.cloud.sangtd.net/planner', label: 'www.cloud.sangtd.net/planner' },
      {
        href: 'https://vi.wikipedia.org/wiki/Việt_Nam',
        label: 'https://vi.wikipedia.org/wiki/Việt_Nam'
      }
    ])
  })

  it('splits the text into plain and linked parts', () => {
    expect(splitTaskLinks('Mở https://example.com/x). xong')).toEqual([
      { text: 'Mở ' },
      { text: 'https://example.com/x', href: 'https://example.com/x' },
      { text: '). xong' }
    ])
  })

  it('returns no links for plain text', () => {
    expect(extractTaskLinks('chỉ có chữ, không link')).toEqual([])
    expect(splitTaskLinks('')).toEqual([])
  })
})
