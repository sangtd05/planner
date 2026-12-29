# Planner

Planner is an OpenCloud web extension for calendars, contacts and tasks. It speaks CalDAV and CardDAV directly to Stalwart, authenticating with the Stalwart email address and an app password stored in the browser.

The single application codebase and the Go server have been removed; Planner only keeps the OpenCloud extension and uses Stalwart as its DAV backend.

## Repository layout

- `ocplanner/` — OpenCloud web extension (Calendar, Contacts, Tasks)

## OpenCloud setup

Planner is served by the OpenCloud proxy from the same origin as Stalwart. Add these routes to `config/opencloud/proxy.yaml`:

```yaml
additional_policies:
  - name: default
    routes:
      - type: query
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
        unprotected: true
```

Restart the OpenCloud service after changing the proxy config, then open Planner and sign in with the Stalwart account. The extension does not need its own container or database.

The `query` route is required because OpenCloud has a built-in REPORT route for `/dav/`; without it, calendar, contact and task REPORT requests are intercepted before reaching Stalwart.

## Development

Node.js 20 or newer and pnpm are required.

```sh
cd ocplanner
pnpm install --frozen-lockfile
pnpm lint
pnpm l10n:check
pnpm check:types
pnpm test:unit --run
pnpm build
```

The build output is `dist/`.

## Releases

Push an `ocplanner-vX.Y.Z` tag matching `ocplanner/package.json`. The release workflow builds the extension and publishes `planner-X.Y.Z.zip`, `md5sum.txt` and `sha256sum.txt` to GitHub Releases.

## License

Apache-2.0. See `LICENSE` and `ocplanner/LICENSE`.
