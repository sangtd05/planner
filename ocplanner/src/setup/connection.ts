import { useConnectionProbe, type ProbeState } from '../composables/useConnectionProbe'
import { hasAuthStore, isAuthenticated, watchAccessToken } from '../jmap/auth'

export const INSTALL_GUIDE_URL =
  'https://github.com/r1cht4/opencloud-planner/blob/main/docs/INSTALL.md'

const JMAP_ROUTES_YAML = `- endpoint: /.well-known/jmap
  backend: https://mail.sangtd.net
  unprotected: true
- endpoint: /jmap/
  backend: https://mail.sangtd.net
  unprotected: true`

const DAV_ROUTES_YAML = `- type: query
  endpoint: /dav/?planner-report=1
  backend: https://mail.sangtd.net
  unprotected: true
- type: regex
  endpoint: '^/dav/(cal|card|pal)/'
  backend: https://mail.sangtd.net
  unprotected: true
- endpoint: /.well-known/caldav
  backend: https://mail.sangtd.net
  unprotected: true
- endpoint: /.well-known/carddav
  backend: https://mail.sangtd.net
  unprotected: true`

const COMPOSE_UP_COMMAND = 'docker compose up -d'

export type AdminSetupStepId = 'compose-file' | 'proxy-routes' | 'restart'

export interface AdminSetupStep {
  id: AdminSetupStepId
  code: string
}

export const ADMIN_SETUP_STEPS: AdminSetupStep[] = [
  { id: 'compose-file', code: JMAP_ROUTES_YAML },
  { id: 'proxy-routes', code: DAV_ROUTES_YAML },
  { id: 'restart', code: COMPOSE_UP_COMMAND }
]

export function probeOutcomeLabel(outcome: ProbeState, $gettext: (text: string) => string): string {
  switch (outcome) {
    case 'ok':
      return $gettext('OK')
    case 'not-configured':
      return $gettext('Not configured')
    case 'unavailable':
      return $gettext('Unavailable')
    case 'unauthorized':
      return $gettext('Unauthorized')
    case 'error':
      return $gettext('Error')
    default:
      return $gettext('Checking…')
  }
}

export function startConnectionProbe(): void {
  const { retest } = useConnectionProbe()

  const run = (): void => {
    void retest().catch((err) => {
      console.error('[planner] connection probe failed:', err)
    })
  }

  if (isAuthenticated() || !hasAuthStore()) {
    run()
    return
  }

  const handle: { stop?: () => void } = {}
  handle.stop = watchAccessToken(() => {
    handle.stop?.()
    run()
  })
}
