export interface TaskDescriptionPart {
  text: string
  href?: string
}

export interface TaskLink {
  href: string
  label: string
}

const LINK_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi
const TRAILING_PUNCTUATION = '.,;:!?'
const BRACKETS: Array<[string, string]> = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}']
]

function trimTrailing(raw: string): string {
  let out = raw
  while (out.length > 0) {
    const last = out[out.length - 1]
    if (TRAILING_PUNCTUATION.includes(last)) {
      out = out.slice(0, -1)
      continue
    }
    let trimmed = false
    for (const [open, close] of BRACKETS) {
      if (last !== close) continue
      const opens = out.split(open).length - 1
      const closes = out.split(close).length - 1
      if (closes > opens) {
        out = out.slice(0, -1)
        trimmed = true
        break
      }
    }
    if (!trimmed) break
  }
  return out
}

function normalizeHref(label: string): string | null {
  const href = /^https?:\/\//i.test(label) ? label : `https://${label}`
  try {
    const parsed = new URL(href)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return href
  } catch {
    return null
  }
}

export function splitTaskLinks(text: string): TaskDescriptionPart[] {
  if (!text) return []
  const parts: TaskDescriptionPart[] = []
  const pattern = new RegExp(LINK_PATTERN.source, LINK_PATTERN.flags)
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[0]
    const start = match.index
    const label = trimTrailing(raw)
    if (!label) continue
    const href = normalizeHref(label)
    if (!href) continue
    if (start > last) parts.push({ text: text.slice(last, start) })
    parts.push({ text: label, href })
    last = start + label.length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

export function extractTaskLinks(text: string): TaskLink[] {
  const seen = new Set<string>()
  const links: TaskLink[] = []
  for (const part of splitTaskLinks(text)) {
    if (!part.href || seen.has(part.href)) continue
    seen.add(part.href)
    links.push({ href: part.href, label: part.text })
  }
  return links
}

export function openTaskLink(href: string, event: MouseEvent): boolean {
  event.preventDefault()
  event.stopPropagation()
  if (!event.ctrlKey && !event.metaKey) return false
  window.open(href, '_blank', 'noopener,noreferrer')
  return true
}
