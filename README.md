# Planner

Planner is a personal calendar and contacts stack: a CalDAV/CardDAV server forked from Radicale, plus the OpenCloud web extension that talks to it.

## Repository layout

- planner/ — Python CalDAV/CardDAV server (fork of Radicale, GPLv3)
- ocplanner/ — OpenCloud web extension (Calendar, Contacts, Tasks; Apache-2.0)
- Dockerfile — server image
- compose.yaml — local server deployment
- config, rights — example server configuration

## Server

Run locally:

sh
python3 -m venv .venv
.venv/bin/pip install -e ".[test]"
.venv/bin/planner --config config


Run tests:

sh
.venv/bin/pytest


Build the container image:

sh
podman build -t ghcr.io/sangtd05/planner:latest .


## OpenCloud extension

The extension source is in `ocplanner/`. Its app id and OpenCloud routes stay `planner`.

sh
cd ocplanner
pnpm install --frozen-lockfile
pnpm lint
pnpm check:types
pnpm test:unit --run
pnpm build


## Releases

Tags choose what is published:

- `planner-vX.Y.Z` — build and push the multi-arch server image `ghcr.io/sangtd05/planner:X.Y.Z` and `:latest`.
- `ocplanner-vX.Y.Z` — build the extension; the version must match `ocplanner/package.json`, then publish `planner-X.Y.Z.zip` and checksums to GitHub Releases.

## License

The server is distributed under the GNU GPL v3 (see `COPYING.md`). The OpenCloud extension is Apache-2.0 (see `ocplanner/LICENSE`).
