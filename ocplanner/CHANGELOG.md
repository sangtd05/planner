# Changelog

All notable changes to OpenCloud Planner are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.12.1] - 2027-01-02

### Changed

- Update `@event-calendar/core` to 5.25.0 and `vue-tsc` to 3.4.5.

### Fixed

- Override `glob` to 15.0.21 and `ws` to 8.23.4 to resolve the open Dependabot security advisories.

## [1.12.0] - 2027-01-02

### Changed

- Replace the CalDAV/CardDAV client with JMAP: calendars, events, contacts and tasks use Stalwart's `CalendarEvent` and `ContactCard` methods, including JSCalendar recurrences, alerts and JSContact cards.
- Store Planner settings in JMAP private metadata on the default calendar instead of a dead DAV property.
- Load tasks only in their open state; completed tasks are skipped at fetch time, and the Kanban Done column is collapsed as a drop target.
- Remove the completed-tasks filter and the obsolete show-completed setting.

### Fixed

- Create the JMAP metadata namespace before saving settings so Stalwart no longer rejects the update with "The namespace does not exist.".

## [1.11.12] - 2026-12-29

### Changed

- Update the remaining OpenCloud dev packages, Fontsource alfa-slab-one and ESLint to the Dependabot versions.

### Fixed

- Use Number.isNaN in the time input component for ESLint 10.

## [1.11.11] - 2026-12-29

### Changed

- Remove the retired Go server and its CI, release image and Docker configuration.
- Update the OpenCloud extension dependencies to the versions from Dependabot.
- Describe Planner as an OpenCloud extension backed by Stalwart CalDAV/CardDAV.

### Fixed

- Remove the unused Go reflected-XSS CodeQL finding by deleting the retired Go server.

## [1.11.10] - 2026-12-29

### Fixed

- Calendar, contact and task REPORT requests carry a routing query so OpenCloud's default `/dav/` REPORT route cannot intercept them.
- Parse Stalwart DAV REPORT resources regardless of file extension.

### Added

- Refresh button in the page header reloads calendars, contacts and tasks from the server.

## [1.11.9] - 2026-12-29

### Fixed

- Route Stalwart's `/dav/pal/` principal path through the proxy as well, so calendar-home-set discovery and settings work.

## [1.11.8] - 2026-12-29

### Fixed

- Update the birthday sync tests for the MKCALENDAR collection creation path.

## [1.11.7] - 2026-12-29

### Fixed

- Creating a calendar now uses MKCALENDAR with a supported component set instead of extended MKCOL, which Stalwart rejects.
- A failed calendar color PROPPATCH no longer makes a successful calendar creation look like it failed.

## [1.11.6] - 2026-12-29

### Fixed

- The Stalwart DAV proxy snippet uses a regex route so OpenCloud's default `/dav/` route no longer shadows `/dav/cal/` and `/dav/card/`.

## [1.11.5] - 2026-12-29

### Fixed

- The proxy setup snippet marks the Stalwart DAV routes as unprotected instead of skipping the access token header.

## [1.11.4] - 2026-12-29

### Changed

- Planner now connects directly to Stalwart CalDAV/CardDAV instead of the bundled Go server.
- Sign in with a Stalwart email and app password; the account stays in the browser.
- Settings fall back to browser storage when the DAV server rejects the principal property.
- Completed tasks are read from the calendar REPORT without the custom `/_tasks/query` endpoint.

## [1.11.1] - 2026-12-29

### Fixed

- Exporting a calendar as `.ics` now includes its tasks and works for task-only calendars instead of reporting "Nothing to export".

## [1.11.0] - 2026-12-29

### Added

- Kanban columns can be reordered by dragging a column header; the order is saved per browser.
- Settings → Calendar has a "Show lunar dates" toggle that turns the lunar date in the week header on or off (on by default).

## [1.10.0] - 2026-12-28

### Added

- Contacts sort by organization, then by last name, with unorganized contacts last; the sort field now offers Organization alongside Last name and First name in Settings.

### Fixed

- The task description editor no longer duplicates characters or moves the caret while typing: it stopped rebuilding the field on every keystroke, which had broken IME composition and caret position.

## [1.9.1] - 2026-12-27

### Fixed

- Two overlapping timed events now render side by side and stay draggable, so a duplicated event can be dragged to another time; only three or more overlapping events collapse into the "+N" stack.

## [1.9.0] - 2026-12-27

### Added

- Duplicate action in the event dialog creates a copy of the event in the same calendar; duplicating an occurrence of a recurring event creates a standalone event for that occurrence.
- Each Kanban column header has a button to create a new task directly in that column's status.

## [1.8.1] - 2026-12-26

### Changed

- Task description is now an inline editable field that detects http(s)/www links directly in the text, underlines and highlights only the link itself (no background blocks), and opens a link with Ctrl/Cmd+click. The separate Links section on the task panel was removed; Kanban card links follow the same underline-only style.

## [1.8.0] - 2026-12-26

### Added

- Task descriptions detect http(s) and www links: the task panel lists them highlighted below the description, and Kanban card descriptions highlight them inline. Ctrl/Cmd+click opens a link in a new tab.

## [1.7.1] - 2026-12-26

### Fixed

- Calendar no longer reloads itself shortly after opening: the background refresh no longer pushes intermediate per-calendar event lists into the grid, and skips updating events when the fetched result is unchanged.

## [1.7.0] - 2026-12-26

### Added

- Week view day headers now show the Vietnamese lunar date in parentheses, e.g. `MON 21/12 (13/11)`; month, day and agenda views stay unchanged.

## [1.6.0] - 2026-12-26

### Added

- Completed Kanban column loads only its first 25 tasks from the server, with a Load more button that fetches the next 25 on demand; the paged state is cached in localStorage. Other columns load all tasks.
- Calendar remembers hidden calendars per user across visits.
- Calendar renders cached events immediately on open and refreshes in the background.

### Changed

- Kanban column order is now To do, In progress, Cancelled, Completed.
- The server adds a paged task query endpoint (`/caldav/_tasks/query`) and lets task REPORT requests skip completed tasks.

## [1.5.0] - 2026-12-26

### Added

- Description textarea auto-grows while typing so long notes stay visible.
- Clicking anywhere on a Kanban card opens the task panel; only the delete button stays separate.

### Changed

- Refined the right-side task panel: wider drawer, rounded controls, grouped spacing and a stronger footer bar.

### Fixed

- Opening a task just to read it no longer saves on close; the panel only saves when a field actually changed, and the Save button stays disabled until then.

## [1.4.0] - 2026-12-26

### Added

- Kanban drag lift, drag-over column highlight and drop settle animation.
- Description preview on Kanban cards, clamped to three lines with an ellipsis.

### Changed

- New/edit task opens as a right-side drawer instead of a centered dialog; the description textarea is taller for long notes.
- Clicking outside the task drawer or pressing Escape saves and closes it.
- Removed the status select from Kanban cards; move tasks by dragging between columns or change status in the task drawer.

## [1.3.0] - 2026-12-26

### Added

- Browser cache in localStorage for tasks, calendar events and contacts: the previous data renders immediately on open while a background refresh updates it. Writing, moving and deleting items updates the cache too.

### Fixed

- Dragging a newly created Kanban card to another column no longer freezes the page: drag handlers no longer trigger reactive DOM updates while the native drag is active.
- A Kanban status select now reverts to the previous status when the server update fails.

## [1.2.0] - 2026-12-26

### Added

- Kanban view for tasks with four status columns (To do, In progress, Completed, Cancelled), drag and drop between columns, a status selector on every card and a status field in the task dialog.

### Changed

- Tasks appear above Contacts in the Planner sidebar.

## [1.1.0] - 2026-12-26

### Changed

- Discover calendars and address books through the DAV `calendar-home-set` and `addressbook-home-set` properties, falling back to the principal when a server does not provide them (Radicale-style layout). This makes the extension work with the Go Planner server, whose collections live under a separate home set.

## [1.0.5] - 2026-12-26

### Fixed

- Release zip now includes the `manifest.json` entrypoint (`remoteEntry-*.mjs`) when newer Vite/module-federation builds emit it at the dist root instead of under `js/`; without it OpenCloud could not load the extension.

## [1.0.4] - 2026-12-26

### Changed

- `.ics` and `.vcf` import now sends the whole file to Planner's bulk import endpoint in one request instead of one WebDAV PUT per event or contact; existing items are still skipped and older servers fall back to per-item import.

## [1.0.3] - 2026-12-24

### Added

- Vietnamese regional date/time format (day-first, 24-hour clock).

### Changed

- Calendar page omits its title row so the calendar grid gets more height; the Settings gear stays in the toolbar.

## [1.0.2] - 2026-12-24

### Changed

- Planner is a full-width app with its own sidebar for Calendar, Contacts, Tasks and Settings; the host OpenCloud sidebar is no longer used.
- Calendar, Contacts, Tasks, Settings and dialogs use the Calino palette and the Fira Sans / Alfa Slab One typography.

## [1.0.1] - 2026-11-24

### Changed

- Calendar week and day view: event blocks show as much as their height allows (time and title,
  one line, or just the coloured block) and every event shows its details in a tooltip on hover and
  keyboard focus. Two overlapping events now use the same stacked block as larger overlaps instead
  of narrow side-by-side columns. A line marks the current time.
- Toolbars sit directly above the content: calendar chips with search, date and "New event" on the
  right; the task filter with "New task"; the contact search (as wide as the list) with "New
  contact", the address book in the title row. The task quick-add row is gone; "New task" opens the
  dialog.
- Primary buttons and selection states use OpenCloud's own colours instead of purple.
- Settings: cards are clearly separated in dark mode, headings are spaced evenly, selects without a
  gear take the full width, the Navigation row has its own hint, the collapsed "Clean up" card says
  what it holds, and Devices lists the server address for apps with auto-discovery.

### Fixed

- The search icon in "Search events" rendered as a filled dot.
- The "go to date" field showed two calendar icons and an empty `mm/dd/yyyy`.
- The opened "Clean up" card was far taller than its content.

## [1.0.0] - 2026-11-24

First public release. One OpenCloud web extension adds **Calendar**, **Contacts** and **Tasks** to
the web UI; the browser talks CalDAV/CardDAV directly to the Radicale server that OpenCloud ships
and proxies on the same origin, so the app has no server component and no database of its own.

### Calendar

- Day, week, month and list views with per-calendar colours and visibility, week numbers, all-day
  events and dark mode.
- Drag-and-drop rescheduling and resizing, both with a confirmation that shows the old and the new
  dates; click a slot to create an event, or drag a range out of the grid.
- Recurring events (daily, weekly, monthly, yearly); a single occurrence can be edited or deleted
  without touching the rest of the series.
- Alarms (`VALARM`) stored in the event itself and selectable in the event dialog.
- Organizer and participants are shown read-only; invitation data is preserved verbatim on save.
- Event search across the loaded range (title, location, description), keyboard navigable.
- `.ics` import and export.
- Touch screens: long-press an event to drag or resize it, long-press an empty slot to drag out a new
  event, tap to open; swiping still scrolls the grid.

### Contacts

- Searchable, sortable contact list with a detail panel; create, edit and delete.
- Name, e-mail, phone, several addresses, organization, title, notes, categories, photo and birthday.
- `.vcf` import/export plus Google and Outlook CSV import/export, with a field-by-field duplicate
  merge.
- Birthday calendar: contact birthdays are materialised as yearly recurring events.

### Tasks

- Dedicated page for CalDAV **VTODO** objects in every task-capable calendar.
- Quick-add and a full dialog (title, description, due date with optional time, priority, calendar).
- Complete and reopen with one checkbox; filters for open, completed and all tasks, plus overdue
  marking.
- Edits patch the stored item, so properties written by other clients survive; conflicts with other
  clients are detected through ETags.

### Reminders

- Browser reminders for events and tasks: every alarm due in the next 24 hours fires while an
  OpenCloud tab is open.
- System notifications after an explicit _Allow_, in-app messages otherwise; one reminder across all
  open tabs.

### Settings

- Settings page (gear icon in every app header) with the tabs General, Calendar, Contacts, Tasks,
  Data, Devices and About.
- Settings are stored per user as a single document on the DAV server, so they follow the user to
  every device.
- Date and time format and the clock follow the browser's region or a fixed region, independent of
  the UI language.
- Tools: collection manager (create, rename, recolour, delete), import/export, backup and restore of
  all calendars and address books as one zip, contacts CSV, duplicate-event cleanup, birthday
  calendar and "connect your devices".
- First-run and status screen: when the DAV backend is unreachable the apps explain why and show
  administrators the fix.

### Files integration

- **Import into calendar** and **Import into contacts** in the Files app context menu for `.ics` and
  `.vcf` files.
- Calendar, Contacts and Tasks can each be pinned to the Files app sidebar, or appear as separate
  entries in the app menu; by default the app menu shows one **Planner** entry.
- Position and order of the apps in the Files sidebar and the app menu are configurable per app.
- **Back to OpenCloud** as the first entry of the in-app sidebar on every Planner page.

### Admin configuration

- Without configuration the app uses the same-origin `/caldav/` and `/carddav/` endpoints of the
  OpenCloud instance; other DAV endpoints can be configured.
- Administrators choose which apps are offered, ship defaults for every user and lock individual
  settings. All keys live under the `config:` block of the `planner` entry in OpenCloud's
  `apps.yaml`.

### Translations

- German, French and Spanish translations, using the gettext workflow of the official OpenCloud web
  extensions; the German UI addresses the user formally ("Sie"), like OpenCloud itself.
- Counts use `$ngettext` with real singular and plural forms instead of an "(s)" suffix.

[Unreleased]: https://github.com/r1cht4/opencloud-planner/compare/v1.0.3...HEAD
[1.0.3]: https://github.com/r1cht4/opencloud-planner/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/r1cht4/opencloud-planner/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/r1cht4/opencloud-planner/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/r1cht4/opencloud-planner/releases/tag/v1.0.0
