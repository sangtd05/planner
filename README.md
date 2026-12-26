# Planner

Planner is a personal calendar and contacts stack: a CalDAV/CardDAV server written in Go backed by MySQL, plus the OpenCloud web extension that talks to it.

![Screenshot](picture.png)

## Repository layout

- Go server at the repository root (`main.go`, `caldav.go`, `carddav.go`, `db.go`, `props.go`, `sync.go`, `bulk.go`, `query.go`, `auth.go`)
- `ocplanner/` — OpenCloud web extension (Calendar, Contacts, Tasks; Apache-2.0)
- `Dockerfile` — server image
- `compose.yaml` — local server deployment with MySQL

## Server

Configuration is through environment variables:

- `PLANNER_DB` (required) — MySQL URL in the same `mysql://user:password@host:3306/database` form used by the other deployment services, for example `mysql://planner:planner@127.0.0.1:3306/planner`
- `PLANNER_DSN` — optional raw Go MySQL driver DSN, used when `PLANNER_DB` is not set
- `PLANNER_ADDR` — listen address, default `:5232`
- `PLANNER_TRUSTED_HEADER` — optional header carrying the authenticated user, for example `X-Remote-User` set by a reverse proxy; leave empty when clients authenticate directly
- `PLANNER_HTPASSWD` — optional htpasswd file with bcrypt hashes (generate with `htpasswd -Bc users alice`)

The server creates its tables on startup. Endpoints:

- `GET /caldav/_tasks/query?status=COMPLETED&limit=25&offset=0` — paged VTODO list across the user's task calendars, sorted like the UI, returning `{"items": [{"href", "calendar", "etag", "ics"}], "total", "hasMore"}`
- `X-Planner-Task-Exclude: COMPLETED` on a `/caldav/` REPORT — omit completed tasks from the response
- `/caldav/` and `/carddav/` — CalDAV/CardDAV (events, tasks, contacts)
- `/.well-known/caldav` and `/.well-known/carddav` — service discovery
- `GET /ping` — health check
- `POST` on a collection with `Content-Type: application/vnd.planner.bulk-import+json` — batched import; body is `{"items": ["<iCalendar or vCard text>", ...]}` and the reply is `{"created": N, "exists": N, "failed": N}`

Supported DAV features: calendar-query and addressbook-query filters with time ranges, multiget, sync-collection (RFC 6578) with tombstones, getctag/sync-token change markers, PROPPATCH/PROPFIND for collection metadata and dead properties, MKCALENDAR, MOVE/COPY for resources, conditional requests with ETag/If-Match/If-None-Match, and UID conflict checks.

Run locally with MySQL:

```
podman compose up -d
```

`compose.yaml` mounts `./users` into the container; create an htpasswd file there before starting, for example `htpasswd -Bc users alice`. Without `PLANNER_HTPASSWD` or `PLANNER_TRUSTED_HEADER` every request is rejected with 401.

Run tests (needs a reachable MySQL database; the test DSN stays in driver format):

```
PLANNER_TEST_DSN='root:root@tcp(127.0.0.1:3306)/planner?parseTime=true&charset=utf8mb4&loc=UTC' go test ./...
```

Build the container image:

```
podman build -t ghcr.io/sangtd05/planner:latest .
```

## OpenCloud extension

The extension source is in `ocplanner/`. Its app id and OpenCloud routes stay `planner`.

```
cd ocplanner
pnpm install --frozen-lockfile
pnpm lint
pnpm check:types
pnpm test:unit --run
pnpm build
```

## Releases

Tags choose what is published:

- `planner-vX.Y.Z` — build and push the multi-arch server image `ghcr.io/sangtd05/planner:X.Y.Z` and `:latest`.
- `ocplanner-vX.Y.Z` — build the extension; the version must match `ocplanner/package.json`, then publish `planner-X.Y.Z.zip` and checksums to GitHub Releases.

## License

The server is distributed under the GNU GPL v3 (see `COPYING.md`). The OpenCloud extension is Apache-2.0 (see `ocplanner/LICENSE`).
