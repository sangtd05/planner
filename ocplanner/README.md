# Planner OpenCloud extension

Vue 3 web extension for OpenCloud that adds Calendar, Contacts and Tasks. It talks CalDAV/CardDAV to Stalwart through OpenCloud's proxy routes on the same origin, using the Stalwart email address and app password entered in the extension. The OpenCloud app id and routes stay planner; the source lives in the `ocplanner/` folder of the Planner repository.

## Development

Node.js 20 or newer and pnpm are required.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm l10n:check
pnpm check:types
pnpm test:unit --run
pnpm build
```

The build output is `dist/`. The extension is released from the repository root with an `ocplanner-v*` tag; the tag must match the version in `package.json`. The published archive is `planner-<version>.zip` with one top-level `planner/` folder.

## License

Apache-2.0.
