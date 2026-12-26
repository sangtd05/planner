import { davFetch } from './useDAVClient'

export const BULK_IMPORT_CONTENT_TYPE = 'application/vnd.planner.bulk-import+json'

export interface BulkImportCounts {
  created: number
  exists: number
  failed: number
}

/**
 * Send a pre-split list of ICS documents or vCards to a collection in one
 * request. The server writes them under one lock and one filesystem sync.
 * Returns null when the server cannot handle the request so callers can fall
 * back to individual PUTs.
 */
export async function postBulkImport(
  targetUrl: string,
  items: string[]
): Promise<BulkImportCounts | null> {
  if (items.length === 0) return { created: 0, exists: 0, failed: 0 }
  const resp = await davFetch(targetUrl, {
    method: 'POST',
    headers: { 'Content-Type': BULK_IMPORT_CONTENT_TYPE },
    body: JSON.stringify({ items })
  })
  if (!resp.ok) return null
  try {
    const data = (await resp.json()) as Partial<BulkImportCounts>
    if (
      !Number.isInteger(data.created) ||
      !Number.isInteger(data.exists) ||
      !Number.isInteger(data.failed)
    ) {
      return null
    }
    return {
      created: data.created as number,
      exists: data.exists as number,
      failed: data.failed as number
    }
  } catch {
    return null
  }
}
