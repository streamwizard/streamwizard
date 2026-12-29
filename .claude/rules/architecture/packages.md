---
paths:
  - "packages/**"
  - "apps/*/src/**"
  - "apps/*/*.config.*"
  - "**/package.json"
  - "**/tsconfig.json"
---

# Imports and packages

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); this page has the detail.

## Imports

- **Inside an app:** import your own code with `@/` (maps to `src/`). `./x` and `./sub/x` (same folder or below) are fine; never climb with `../` or `../../`. The alias is set up in every TypeScript app (`"paths": { "@/*": ["./src/*"] }` in its tsconfig). Exceptions: `src/instrumentation.ts` in the Next apps imports `../sentry.server.config` / `../sentry.edge.config` (Sentry keeps them at the app root), and root config files (`next.config.ts`, `sentry.*.config.ts`) import `./src/...`.
- **Inside a package:** use relative imports. Never `@/`: package source is compiled by the consuming app, so `@/` resolves against that app's `src/`. The shadcn components in `packages/ui` importing `@/lib/utils` are a legacy exception; do not add more.
- **Across workspaces:** always `@repo/<package>` or a subpath listed in its `package.json` `exports`. Never a relative path into another app or package, and never `@repo/<package>/src/...`. A new entry point means a new `exports` entry. The one exception is Tailwind's `@source "../../../../packages/<pkg>/src"` in an app's `globals.css`, which tells Tailwind to scan a workspace package for classes; add one when an app starts rendering a package's Tailwind classes.
- **`@repo/ui` components in server components** (pages, layouts and any file without `"use client"`): import the file by subpath, `@repo/ui/components/ui/<name>`, never the `@repo/ui` barrel. Through the barrel, one client component pulls the whole kit into the page bundle (SW-286). Client components may keep using `@repo/ui` until the barrel is split.
- **Test mocks follow the same rules:** `mock.module("@/lib/env", ...)` in apps, never `mock.module("../...")`.
- **Existing `../` imports** (discord-bot, web-streamwizard, workflow-engine and web-admin have many, streamwizard-bot and rest-api a few; the other apps have none outside the exceptions above): convert them in files you are already changing, and never add new ones. No mass rewrites in unrelated PRs; a per-app conversion is its own PR.

## Shared packages

| Package | Use it for |
|---------|-----------|
| `@repo/supabase` | All Supabase clients, generated `Database` types, query modules, token helpers. The one account deletion every app runs (`/queries/accounts/deletion`; an app only passes in its own services). |
| `@repo/twitch-api` | Typed Twitch Helix client (`TwitchApi`). |
| `@repo/twitch-eventsub` | EventSub transport and shard management; which channel a notification belongs to (`/receiving-broadcaster`); the subscriptions each channel gets (`/subscriptions`). |
| `@repo/twitch-assets` | Twitch-derived widget data: ads, polls, predictions, labels, emotes, credits. `/request` answers the lookups the overlay route and the signed-in route share. |
| `@repo/discord-api` | Discord REST client. Helpers that ask Discord nothing have their own subpath: `/mentions` (text in which nothing pings), `/nonce` (a retry doesn't post twice; server only), `/permissions` and `/role-rules` (may the bot hand out this role). `readServerRoles` reads what that last one needs. |
| `@repo/discord-message` | Message builder schema, buttons, variables, limits, themes, the words on a banner (`/lettering`). The posts our bot writes itself: go-live alerts (`/alerts`), stream recaps (`/recap`), clip posts (`/clips`), welcome messages (`/welcome`). |
| `@repo/discord-bot-client` | How a web app asks the Discord bot to do something at once (server only), and `/contract`: the paths, bodies and answers both sides import. |
| `@repo/telegram-api` | Telegram client. |
| `@repo/ui` | Shared React components; overlay renderers via `@repo/ui/overlay`; chat and message builders; the channel and role pickers, save bar and setting row of the Discord pages (`/components/discord/*`). |
| `@repo/schemas`, `@repo/types` | Shared Zod schemas and TypeScript contracts (EventSub payloads, WS messages). `@repo/schemas` has no `.` entry, one subpath per file: the folders `eventsub/*`, `widgets/*` and `auto-switcher/*`, and files at the root such as `ws-server`, `streamwizard-events`, `platform-events`, `twitch-scopes`, `ids`, `discord-webhook` and `discord-emoji` (is this one emoji). `@repo/types` holds types only, one subpath per file. |
| `@repo/storage` | S3-compatible storage (R2, MinIO). |
| `@repo/fonts` | Google Fonts served from our own origin: `/stylesheet` builds the browser URLs, `/proxy` is the route handlers each overlay-rendering app mounts under `/api/fonts`. Never link fonts.googleapis.com or fonts.gstatic.com directly. |
| `@repo/obs-web`, `@repo/proxmox`, `@repo/backups`, `@repo/alerting` | Domain/infrastructure logic. |
| `@repo/cms` | Rules for blog posts, guides and challenges: the list of content types (`CONTENT_TYPES`; ask it what a type has instead of comparing with a name, see the README), the document format, cache tags, publishing states. The publish checks are in `/publish/*` (`/publish/check-row` runs them on a stored post, lookups included; `/publish/refresh-site` tells the site to show a change), the draft they read in `/draft/*` (`/draft/derive-draft` turns it into what the database stores), Markdown in `/markdown/*`, keys and text of AI agents in `/agent/*`, comparing versions in `/diff/*`. |
| `@repo/sentry` | Sentry options and integrations; the commit the app runs (`/commit`). Bun services wire it in `src/sentry.ts`; Next apps in `sentry.server.config.ts`, `sentry.edge.config.ts` and `src/instrumentation*.ts`. |
| `@repo/posthog`, `@repo/metrics` | Product analytics; metrics. |
| `@repo/logger` | Stream-event logger only (`streamEventsLogger`), not a general logger. |
| `@repo/service-token`, `@repo/node-token` | Per-service Ed25519 tokens for calls into ws-server, rest-api `/internal/*` and the discord-bot API (signing, `createServiceAuth` for the receiving side, JWKS env schemas in `/jwks`) and `Authorization: Bearer` parsing (`/bearer`); OBS/ingest node tokens. |
| `@repo/obs-node-contract` | What an OBS node and our apps send each other: the OBS command batch (`/command`), the metrics stream (`/metrics`), the viewer's window messages (`/viewer-relay`), plan limits (`/plan-limits`) and the test cases both sides run (`/cases/*`). Nodes update later than the apps, so a new field is optional and an unknown one is dropped, never refused. |
| `@repo/obs-command` | Runs OBS requests on a user's own running Cloud OBS, through the node's `/obs` command route: the only client for it (workflow engine, and rest-api for the auto switcher). The caller picks the time limit. Server only. |
| `@repo/workflow-intake` | Handing events to the workflow engine's `workflow-events` queue (the bot's EventSub notifications, rest-api's stream online/offline), and the bot's count of chat messages for timers. |
| `@repo/ttl-cache` | The in-process TTL cache (`TtlCache`), `createWindowLimit` and `MissLimiter`. Every cache, cooldown and fixed-window counter (see [caching.md](caching.md)). |
| `@repo/client-address` | `clientAddress(headers, peer)`: the address a request came from, behind our proxy and Cloudflare. For rate limits and lockouts; Next apps use `nextClientAddress(headers)`. Never read `CF-Connecting-IP` or `X-Forwarded-For` yourself. |
| `@repo/work-loop` | `startWorkLoop`: a background loop that waits between passes, can be woken early and stops quickly. |
| `@repo/workflows` | Workflow step catalog, definition schema and validator, neutral events, conditions, variables, queue contracts ([workflows.md](workflows.md)). |
| `@repo/commands` | Chat commands for Twitch and Discord together: the settings, the ready-made ones that say a text, the values in an answer, who may use one, and running it (an answer or a workflow). Both bots and the Commands page use it. Also what a timer can be and when it is due (`timers`), for the engine and the Timers tab, and how the viewer queue is set and opened (`queue`). |
| `@repo/user-state` | Per-user widget state service. |
| `@repo/ws-client` | Server-to-server ws-server clients: HTTP calls into its internal endpoints (broadcast, socket revoke, ingest sessions), signed with `@repo/service-token`, and `ServiceSocket` (`/service-socket`) for reconnecting service sockets. Not a browser WebSocket client. |
| `@repo/typescript-config` | Shared tsconfig bases. |

### Package layout

Packages get the same care as apps. Based on Turborepo's guidance on [internal packages](https://turborepo.dev/docs/core-concepts/internal-packages) and [structuring a repository](https://turborepo.dev/docs/crafting-your-repository/structuring-a-repository) (explicit `exports`, no barrel files):

- **One purpose per package**, and the name says what it is. A new purpose is a new package, not a new folder in a nearby one. `@repo/ui` is the known exception (primitives, overlay runtime, chat, message builder, each behind its own entry point); new domains do not go into it, and the overlay runtime and its schemas are the first candidate to split out as `@repo/overlay`.
- **Group by domain inside `src/`.** Once a package has more than about 8 source files at its root, or file names share a prefix (`discord-*`, `ticket-*`), that prefix becomes a folder: `queries/discord/voice.ts`, not `queries/discord-voice.ts`.
- **The public API is the `exports` field.** Every entry point is listed there; anything not exported is private and must not be imported from outside. Shared internals go in `src/lib/` (never exported). For a folder that is public by design, use a subpath pattern (`"./queries/*": "./src/queries/*.ts"`) instead of one hand-written line per file; a pattern makes every file in that folder public, so move helpers into `src/lib/` before switching (as `@repo/supabase` did with `with-metrics.ts`).
- **No barrel files.** No `index.ts` inside a folder, and no `foo.ts` next to a `foo/` folder, that re-exports it; consumers import the file they need. Barrels pull whole folders into every bundle, including server-component bundles. The package's `.` entry (`src/index.ts`) is allowed but uses **named** re-exports only (`export { X } from "./x"`, never `export *`), lists only the package's main API, and does not repeat what a subpath already exports. Everything else is reached through its own subpath or a subpath pattern.
- **No side effects at import** beyond what the package exists for (no connections opened, no timers, no env parsed for features the caller didn't use).
- **Declare it: `"sideEffects": false`** in the `package.json` of every package a Next app imports, so the bundler can drop the files a page doesn't use. A package that imports CSS lists those files instead (`"sideEffects": ["*.css"]`). Only set it when the package really has no import-time side effects (previous bullet).
- **`package.json` shape:** `"name": "@repo/<folder>"`, `"private": true`, `"type": "module"`, and `exports` entries of the form `{ "types": "./src/x.ts", "default": "./src/x.ts" }` that point at TypeScript source. There is no build step; the consuming app compiles it. Scripts: `check-types` (`tsc --noEmit`) always, `test` when there are tests. `tsconfig.json` extends `@repo/typescript-config/base.json` (or `react-library.json` for React packages).
- **Packages never import from apps**, and imports between packages go one way (no cycles).
- **Every package has a `README.md`:** what it's for, its entry points, and every env variable it reads.
- **Tests sit next to the file** (`*.test.ts`), relative imports inside (see Imports above).

**Current state:** these packages have flat `src/` roots with more files than the rule above allows: `@repo/twitch-api`, `@repo/cms`, `@repo/discord-message`, `@repo/metrics`, `@repo/obs-web`, `@repo/posthog`, `@repo/twitch-assets`, `@repo/alerting` (which also has `rules.ts` beside `rules/`), `@repo/commands`, `@repo/service-token` and `@repo/backups`. The `.` entry uses `export *` in ui, metrics, cms, discord-message, backups, obs-web, proxmox, alerting and ws-client. `@repo/ui` exposes two big barrels, `src/index.ts` (the whole shadcn kit) as `.` and `src/overlay-exports.ts` as `./overlay`, and apps import the bare `@repo/ui` in many files. Not every package a Next app imports sets `sideEffects` yet. `@repo/schemas` is the reference for a restructured package: domain folders in `src/`, one `"./*"` pattern export, no `.` entry. Restructure one package per PR, and keep the old export paths working (or update every import) in the same PR.
