import { fetchJmapSession, jmapCall, jmapAccountId } from './client'

async function batchSize(): Promise<number> {
  try {
    const session = await fetchJmapSession()
    const limit = Number(session.capabilities?.['urn:ietf:params:jmap:core']?.maxObjectsInGet)
    return Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 500
  } catch {
    return 500
  }
}

export async function jmapQueryIds(
  method: string,
  args: Record<string, unknown>
): Promise<string[]> {
  const accountId = await jmapAccountId()
  const ids: string[] = []
  let position = 0
  for (;;) {
    const response = await jmapCall(method, {
      accountId,
      ...args,
      position,
      limit: 500,
      calculateTotal: true
    })
    const page = Array.isArray(response.ids) ? response.ids.map(String) : []
    ids.push(...page)
    if (page.length === 0) break
    const total = typeof response.total === 'number' ? response.total : null
    position += page.length
    if (total !== null ? position >= total : page.length < 500) break
  }
  return ids
}

export async function jmapGetObjects(
  method: string,
  ids: string[],
  properties?: string[]
): Promise<Array<Record<string, unknown>>> {
  if (ids.length === 0) return []
  const accountId = await jmapAccountId()
  const size = await batchSize()
  const list: Array<Record<string, unknown>> = []
  for (let i = 0; i < ids.length; i += size) {
    const args: Record<string, unknown> = { accountId, ids: ids.slice(i, i + size) }
    if (properties) args.properties = properties
    const response = await jmapCall(method, args)
    if (Array.isArray(response.list)) {
      list.push(
        ...response.list.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
      )
    }
  }
  return list
}
