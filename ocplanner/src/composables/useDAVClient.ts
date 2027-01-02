export {
  STALWART_AUTH_KEY,
  accessTokenValue,
  buildAuthHeaders,
  clearStalwartCredentials,
  currentAuthorization,
  getStalwartCredentials,
  hasAuthStore,
  hasStalwartCredentials,
  isAuthenticated,
  setStalwartCredentials,
  watchAccessToken,
  type StalwartCredentials
} from '../jmap/auth'

export {
  JmapError,
  buildDAVHeaders,
  davResourceName,
  davUserId,
  ensureJmapReady,
  fetchJmapSession,
  jmapAccountId,
  jmapCall,
  jmapDownload,
  jmapGetState,
  jmapRequest,
  jmapUpload,
  jmapUserId,
  resetDAVClient,
  resetJmapClient,
  type JmapAccount,
  type JmapSession
} from '../jmap/client'

import { ref } from 'vue'
import { ensureJmapReady } from '../jmap/client'

export function useDAVClient() {
  const isReady = ref<boolean>(false)
  const ready = { calendar: ref<boolean>(false), contacts: ref<boolean>(false) }
  const states = { calendar: ref<null>(null), contacts: ref<null>(null) }
  async function ensureReady(): Promise<boolean> {
    const ok = await ensureJmapReady()
    isReady.value = ok
    ready.calendar.value = ok
    ready.contacts.value = ok
    return ok
  }
  function init(): Promise<void> {
    return ensureReady().then((): undefined => undefined)
  }
  function getState(): null {
    return null
  }
  return {
    states,
    isReady,
    ready,
    error: ref<string | null>(null),
    init,
    ensureReady,
    getState
  }
}
