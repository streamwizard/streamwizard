---
paths:
  - "apps/web-streamwizard/**"
  - "apps/web-admin/**"
  - "apps/web-overlay/**"
  - "packages/ui/**"
---

# Web apps

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); this page has the detail.

## Web apps

All three use the Next.js App Router (Next 16, which differs from older docs: read `node_modules/next/dist/docs/` before using an unfamiliar API). Route handlers live in `src/app/api`, except auth callbacks (`(auth)/auth/...`) and generated files (`llms.txt/route.ts`, `sitemap.ts`, `robots.ts`). Server-only code stays out of client components.

- **Mark server-only modules.** Any `src/lib/` or `src/server/` file that imports `supabaseAdmin`, `next/headers`, a token signer or a server-only env value starts with `import "server-only";` (add `server-only` to the app's dependencies). The build then fails if a client component imports it. Pure helpers that the client also needs go in their own file.

### Server actions vs API routes

**Default to server actions** (`"use server"` functions in `src/actions/`) whenever our own React code needs the server: form submits, button clicks, saves, deletes, toggles. They are typed end to end, need no fetch code or URL, and can revalidate the page in the same round trip.

- **Reads go in server components**, not in a server action and not in a `fetch` to our own API. Load data where the page renders it.
- **Client-side reads after load** (filters, search-as-you-type): call a server action if it's occasional. The client runs server actions one at a time, so frequent polling or parallel reads need a route handler (below).
- **Shared backend endpoints go in `apps/rest-api`, not in a Next app:** webhooks (Twitch EventSub, Proxmox, ...), anything another service, a node or a third party calls, and any endpoint more than one app uses. If you're unsure where an endpoint belongs, it belongs in rest-api.
- **A Next app keeps a route handler (`src/app/.../route.ts`) only when it belongs to that app itself:**
  - its own sign-in callbacks (OAuth / Supabase auth callback, Discord account link)
  - its own `/api/health` probe (which names the running commit, see [backend-services.md](backend-services.md)). It checks nothing else: Docker restarts the app on it. Whether the app reaches the database and rest-api is on `/api/health/ready` (`@repo/supabase/next/ready`), for the alert rule `probe.app_not_ready`
  - endpoints its own pages poll or read in parallel (web-admin metrics panels, overlay widget state in web-overlay)
  - streaming responses, uploads and downloads for its own UI
  - fire-and-forget writes that must not queue behind other actions (the `/api/activity` analytics relay)
  - cached proxies of public third-party data for its own UI (`/api/fonts/google-catalog`)
  - on-demand revalidation, even when another service (web-admin, rest-api) calls it, because only this app can clear its own cache; authenticate it with a shared secret or service token
  - Next-only work: generated files like `llms.txt`
  - the browser's error reports on their way to Sentry (`sentry-tunnel/route.ts`, reached as `/monitoring`)
- **A server action is a public POST endpoint.** Anyone can call it with any arguments. Every action checks auth itself as its first step, and validates input with Zod. Never rely on the button being hidden.
  - web-streamwizard: `getAuthContext()` / `tryAuthContext()` (`src/lib/auth.ts`).
  - web-admin: `requireAdmin()`, `requireAdminContext()` (gives `{ userId, adminClient }`) or `tryAdminContext()` (returns `null`) from `src/lib/auth/admin-context.ts`, all built on `assertAdmin()` (`src/lib/auth/assert-admin.ts`). CMS and Discord actions use the section wrappers `requireCmsAdmin()` / `parseCmsInput` (`lib/cms/action.ts`) and `requireDiscordAdmin()` / `parseInput` / `parseId` (`lib/discord/action.ts`).
  - web-overlay (no user session): parse the subscriber token and item id with Zod, then call `resolveOverlayItem(subscriberToken, itemId)` (`src/lib/overlay-item-auth.ts`). The owner and config come from that lookup, never from arguments.
- **An open tab calls the next release's actions with this release's arguments.** So for one release:
  - New input goes in as an **optional field of an object the action already takes**, and the action does something sensible without it. Make it required in the release after.
  - **Don't add or remove a parameter** on an action that open tabs save with, not even an optional one. Next puts the parameters in the action's id, so the id changes and the old tab gets "Failed to find Server Action". Renaming or moving the action changes the id too.
  - If the signature has to change, add a new action next to the old one and delete the old one a release later. New actions that may grow take one object.
  - Ids only stay the same between builds when `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is set at build time (`docs/dokploy-deploy.md`).
- **Layout:** `src/actions/<domain>/<file>.ts`, the domain named after the route section (`clips/`, `discord/`, `nodes/`). No loose files at the `actions/` root, and split a folder once it holds about 15 files. Every file in `actions/` (tests aside) is `"use server"`; helpers without it go to `src/lib/<domain>/`.
- **Don't wrap a route handler in a server action, call our own API from a server action, or import a server action into a route handler.** Both call the same server-only helper (`src/server/`, `src/lib/`) or `@repo/supabase/queries/*` function.
- **Backend services** (rest-api, ws-server, bots) are not Next.js apps. Calls between services stay HTTP with service tokens.

### Dashboard (`apps/web-streamwizard`)

- Route groups: `(public)`, `(auth)`, `(protected)` dashboard, and `api`. `src/proxy.ts` plus the `(protected)` layout gate signed-in routes.
- **Mutations are server actions in `src/actions/`**, following one pattern:
  1. `getAuthContext()` (throws) or `tryAuthContext()` (returns `null`) from `src/lib/auth.ts`, or `getAuthContextOrRedirect()` in an action that ends on another page, gives `{ supabase, user, broadcasterId }`.
  2. Validate input with Zod (schemas in `src/schemas/`).
  3. Call a `@repo/supabase/queries/*` function.
  4. Return a plain `{ data, error }` or `{ success, error }`. Do not throw to the client.
- Broadcaster ids come from `resolveBroadcasterId`: the account's own `integrations_twitch` row, the same row the channel policies check. Never take one from the session's user object: `user_metadata` is editable by the user, and a Twitch identity on the account is not always its channel.
- A page asks for the signed-in user with `getSessionUser()` (`src/lib/session.ts`) or `getPageAuthContext()` (`src/lib/auth.ts`). Signed out goes to `/login`; a check that failed throws and shows the error screen.
- Pages and layouts are server components; editors, modals and forms are `"use client"`.

### Admin (`apps/web-admin`)

Separate, access-controlled ops console with its own proxy, actions and API routes. Keep admin-only privileges out of streamer-facing apps.

- `src/proxy.ts` denies every page to anyone who isn't a strong-session admin (pages redirect with `?next=`, server actions get a plain-text 401, 403 or 503), but lets `/api/*` through. **Every route handler starts with `const { session } = await getAdminSession(); if (!session) return 401`**; only `/api/health`, `/api/health/ready` and `/auth/callback` are open.
- Route handlers here are SWR polling endpoints for the dashboards (`/api/metrics/*`, `/api/backups*`, `/api/nav-counts`) and uploads (`/api/discord/banner-upload`). Mutations are server actions in `src/actions/`.
- **Poll with `usePoll`** (`src/hooks/use-poll.ts`, or `useMetricsPoll` in the chart kit for the header's range), and refresh a server-rendered page with `<AutoRefresh renderedAt={new Date().toISOString()} complete={...} />`: they keep the last numbers after a failed request and put "Not up to date" in the header. Never write "live" next to numbers without one of them. A metrics route whose read fails answers with `metricsDown()` (503), or with `incomplete: true` when only some of its sources failed, never with an empty answer; `metrics-routes.test.ts` checks every route under `/api/metrics`.
- **An average of averages is weighted** by how many measurements each one covers (`meanByTime` in the chart kit, `weightedMean` in `src/lib/weighted-mean.ts`), so a query that returns a mean returns its count too.
- **Show a date or time with `<LocalTime iso={...} format="..." />`** (`components/shared/local-time.tsx`), never with `toLocaleString()` in markup: the server renders in UTC, and React keeps that text. Text that can't be a component (a toast, a title) uses `formatLocalTime` from `lib/local-time.ts`, in the browser only (`useHydrated()` when it renders on load).
- Actions report failures through `src/lib/actions/action-error.ts`: throw an `ActionError` for a message the admin should see, and catch with `toActionError(error, tag, fallback)` (`{ success, error }`) or `toDataError(...)` (`{ data, error }`), which report anything else and return the fallback.
- **Every action that changes something, or opens a customer's screen, password, files or logs, goes through `logged()`** (`src/lib/admin-log/logged.ts`): wrap the call that does the work, after the auth check and the input check. It adds one row to `admin_actions`: who, what, for whom, on which id, and whether it worked. Ids only, never a name, an email address, a secret or typed text. A new kind of action gets a key and its words in `src/lib/admin-log/actions.ts`: `opens` for one that shows a customer's screen, password, files or logs (no row, no answer), `repeats` for one the page does by itself (one row an hour). `logged-actions.test.ts` fails for an action or a changing route handler without it; one that only reads goes on its list. Tests of actions call `keepAdminLog()` (`src/lib/admin-log/test-admin-log.ts`) to see the rows.

### Overlay playback (`apps/web-overlay`)

`src/app/[overlayId]/page.tsx` renders the OBS browser source. Scenes (`overlay_scenes`) and items (`overlay_items`) load server-side through `src/lib/overlay-loader.ts` (`server-only`, `supabaseAdmin` plus query modules), not through a server action. Overlays load by their current slug only, and only while active. Clip video plays straight from Twitch's CDN; the server only fetches the URL.

An overlay stays open in OBS for hours with nobody there to refresh it:

- **Every load retries by itself** through `loadWithRetry` and `fetchOk` (`packages/ui/src/lib/load-with-retry.ts`): capped backoff with jitter, and a longer wait after a 429. Don't write another retry loop. A loop with its own schedule takes its waits from `retryDelayMs`.
- **State kept up to date by WebSocket events goes through `useLiveWidgetState`,** which reads again after a reconnect and lets a state end when its end event was missed. When the event only says that something changed (`streamwizard.viewer_queue`), the spec's `readAgainOn` makes it read again, at most once every 3 seconds.
- **A failed load shows nothing.** No error text and no background: the overlay sits on top of the stream. Details go to the console, and to Sentry from the server. Server actions say whether asking again can help, so "nothing there" and "failed" never look the same.
- **A message is only for a person.** An overlay that was deleted, reset or switched off shows nothing in OBS or a streaming app, and explains itself in a normal browser: `isPersonsBrowser` (`src/lib/overlay-client.ts`) decides, and says no when it can't tell.

`LiveOverlayCanvas` lays what workflows changed (`overlay_item_live_states`) over the design while the overlay is open (`useLiveOverlay` in `packages/ui/src/components/overlay/live/`). Hidden elements are never sent to the page, which is public; when one is shown, the page asks `/api/overlay/live` with its subscriber token. That is a route, not a server action, because an overlay stays open in OBS across deploys.

### Page metadata (every new page)

Every new `page.tsx` exports metadata: `export const metadata: Metadata` for static pages, `generateMetadata()` for dynamic ones (`params` is a Promise in Next 16; await it). Copy follows `docs/tone_of_voice.md`.

- **When `generateMetadata` and the page need the same record, load it once:** call one loader wrapped in React `cache()` (or an `unstable_cache` loader for public content) from both. Never call an uncached query or Helix helper twice per request.
- **Every `unstable_cache` entry is a file on the server's disk, a stored `null` too.** A key that comes from the address gets an entry only when a cached list says it exists. Look up the rest without storing anything: `getPublishedPost()` in `lib/cms/public.ts` is the example. Don't throw inside the callback for "not found": Next then keeps serving the copy it had.

**Public pages** (web-streamwizard `(public)`):

> A public page must rank in Google **and** be quotable by AI search (ChatGPT, Perplexity, Google AI Overviews). Beyond the metadata below: one `<h1>`, clear headings, alt text on images, links to related pages, and the page's main answer in plain words near the top. Facts AI tools can lift as-is (what it does, who it's for, what it costs) beat marketing lines. Add an FAQ with `faqPageSchema` where people have real questions, and list the page in `lib/seo/llms.ts` (the `/llms.txt` index).

- **`title`: the page name only.** The root layout template adds ` – StreamWizard`; don't repeat the brand.
- **`description`:** one or two plain sentences, about 150 characters, saying what the page gives the streamer.
- **`alternates: { canonical: absoluteUrl("/path") }`** from `@/lib/seo/seo`.
- **Never set your own `openGraph` or `twitter` block.** It replaces the root one and drops the segment's `opengraph-image.tsx`. Next copies the page's title and description into the share cards by itself. For a custom share image, add an `opengraph-image.tsx` in that route segment built with `renderOgImage()` from `@/lib/seo/og-image` (title lines mirror the page's `<h1>`, subline is the first sentence of its description), plus a `twitter-image.tsx` that re-exports it: `export { default, alt, size, contentType } from "./opengraph-image";` An image that is drawn per request (a `[slug]` route) starts with `refuseShareImage()` from `@/lib/seo/share-image-limit`.
- **Structured data** through `<JsonLd schema={...} />` (`@/components/public/seo/json-ld`) with the builders in `@/lib/seo/seo` (`breadcrumbSchema`, `faqPageSchema`, `softwareApplicationSchema`, ...). Don't write JSON-LD by hand.
- **Add the path to `PUBLIC_ROUTES` in `lib/seo/seo.ts`.** That allowlist feeds the sitemap and `/llms.txt`; a page not on it is not in the sitemap. Bump its `lastModified` when the page copy changes.
- **Pages that must stay out of search** (roadmap, goodbye, error pages): `robots: { index: false }` and leave them off `PUBLIC_ROUTES`.
- **Dynamic pages** (blog, guides, authors, categories): build title, description and canonical from the record in `generateMetadata`, call `notFound()` for an unknown slug and `permanentRedirect()` for an old one. They are *not* in `PUBLIC_ROUTES`: `app/sitemap.ts` adds `/blog`, `/guides` and every published post from `listSitemapEntries()`, every author and category with a post search engines may list, and every shared workflow from `loadLibrary()` (`/workflows` itself is in `PUBLIC_ROUTES`). Filtered index views (`?q=`, `?tag=` ...) and pages without such a post get `robots: { index: false, follow: true }`. Page 2 and up (`?page=2`) are their own canonical, and a page number that doesn't exist is a 404. These routes have no `loading.tsx`: it starts the stream, and after that a `notFound()` or a redirect goes out as a 200. Check first, then put the skeleton in a `<Suspense>` (`content-index.tsx`). To list `/blog` or `/guides` in `/llms.txt`, extend the `llms.test.ts` allowlist with the CMS index paths rather than adding them to `PUBLIC_ROUTES`.

**Signed-in and auth pages** (dashboard, deck, settings, obs-viewer, auth callbacks):

- **`title` only**, so the browser tab says where you are. No description, canonical or JSON-LD, and never in `PUBLIC_ROUTES`.
- **Exception: `/login`** is meant to rank for "streamwizard login": it keeps a description and `alternates: { canonical: absoluteUrl("/login") }` (which folds `?next=` variants), and stays off `DISALLOWED_PATHS` and off `PUBLIC_ROUTES`.
- Dead-end auth pages (`/unauthorized`, `/auth/auth-code-error`) add `robots: { index: false, follow: false }`.
- A new top-level signed-in path (not under `/dashboard`) goes in `DISALLOWED_PATHS` in `lib/seo/seo.ts` so `robots.txt` blocks it.

**web-admin and web-overlay:** `title` only, the page name without the brand (web-overlay's root layout adds ` · StreamWizard Overlay` through its `title.template`). Both root layouts already set `robots: { index: false }`; don't override or repeat it.

**Current state:** not every web-streamwizard page exports metadata yet, signed-in pages among them. Add a `title` when you touch one of those.

### Components (all web apps)

How a dashboard page looks (layout, text, color, buttons, states) is in [dashboard-ui.md](dashboard-ui.md); this part is about where files go.

Every component lives in `src/components/`, grouped by feature. `src/app/` only holds Next.js route files. Based on [bulletproof-react](https://github.com/alan2207/bulletproof-react/blob/master/docs/project-structure.md) (feature folders, one-way imports, no barrels), adapted so all UI sits in one place.

```
src/
  app/                 routes only: page, layout, loading, error, not-found, route, metadata files
  components/
    <feature>/         everything for one feature: clips/, overlays/, vods/, users/, backups/ ...
      <sub-area>/      optional, for big features (overlays/inspector-fields/)
    shared/            cross-feature pieces: date picker, page tabs, time-range selector
    layout/            app shell: site header, sidebar, nav, dashboard frame
  providers/           React context providers
  hooks/               shared hooks at the root; hooks/<feature>/ for one feature's hooks (overlays/, obs/, deck/, widgets/)
  lib/                 helpers shared by several features
  stores/              client state stores (zustand)
  schemas/             Zod schemas for actions and forms
  types/               exported types by domain
  server/              server-only integrations (Twitch EventSub, Discord); import "server-only", never "use server"
  actions/             server actions (see Dashboard above)
```

Rules:

- **No components in `src/app/`.** A page imports from `@/components/...` and only composes them. No `_components/` or other private folders.
- **No loose files at the `components/` root.** Every file belongs to a feature, `shared/` or `layout/`.
- **Split a folder once it holds about 15 files** (tests not counted). Group by sub-area, named after the route or the part of the screen: `discord/tickets/settings/`, `overlays/editor/canvas/`, `shared/charts/`. Pieces several sub-areas use stay at the folder root. Sub-areas of one feature may import each other.
- **Features don't import other features.** Imports flow one way: `@repo/ui`, then `shared/` and `layout/`, then `<feature>/`, then `app/`. If two features need the same component, move it to `shared/`. The page is where features meet.
- **Generic primitives** (button, dialog, card, inputs) live in `@repo/ui`, not in an app. `shared/` is for StreamWizard-specific pieces used by more than one feature.
- **A Discord settings form uses the pieces in `@repo/ui/components/discord/*`:** `SaveBar` (`save-bar`), `SettingRow` (`setting-row`) and the channel and role pickers (`pickers`). They are for both dashboards, so don't make one in an app. Pages and actions about a streamer's server start from `requireDiscordServer` and `discordServerAction` ([Discord servers](./discord-servers.md)).
- **A file of the streamer is picked or uploaded in one window: `AssetPickerDialog`** (`shared/media/asset-picker-dialog.tsx`). It has their folders, search and upload. A field that takes only some kinds passes `kindFilter`, one that changes a file first (cuts it to a banner) passes `prepare`, and one that can't use every file passes `check`. Don't build a second one: `lib/media/one-picker.test.ts` fails on it.
- **Don't make it shared until it repeats.** A component starts in its feature and moves to `shared/` when a second feature needs it.
- **No barrel `index.ts` files.** Import the file directly (`@/components/vods/timeline/video-timeline`). Barrels pull whole folders into server-component bundles.
- **Feature-only hooks** go in `src/hooks/<feature>/`; shared ones at the `src/hooks/` root. Feature-only helpers may sit in the feature folder; once a second feature uses them, they move to `src/lib/`.
- **File names are kebab-case, one exported component per file.** Small private helper components in the same file are fine.
- **A button with only an icon is `IconButton` from `@repo/ui`.** Its `label` is required: it is the name for screen readers and the tooltip. A row of controls for one thing is a `Toolbar` with a `ToolbarItem` around each control, so it is one Tab stop. Older icon buttons move over when you touch them.
- **A CMS shortcut lives in `src/lib/cms/shortcuts.ts` (web-admin).** Menus show it with `<MenuShortcut name="..." />`, other text with `describeShortcut(name, useIsMac())`, and our own key handlers ask `isShortcut()`. Never write "Ctrl K" in markup: a Mac shows ⌘K.
- **Server components by default.** Put `"use client"` on the smallest component that needs state, effects or browser APIs, not on whole pages or folders.

**Current state:** all three web apps follow this layout (2026-11): no loose root files, no type folders, no barrels, no components in `src/app/`. web-overlay's actions (`clips.ts`, `custom-widget.ts`) are loose at the `actions/` root. These cross-feature imports are left: in web-admin `reader-comments/reader-comments-list.tsx` imports from `content/`; in web-streamwizard `widgets/editor/widget-fields-panel.tsx` imports from `overlays/`, and `values/value-starters.tsx` and two Discord forms (`time-form.tsx`, `ticket-hours-form.tsx`) import from `workflows/`. Generic pieces in `shared/` that belong in `@repo/ui` (stat cards, the date picker, web-admin's `responsive-dialog`, `data-list`, `filter-panel`, `page-header`) move there in their own PR.

## Overlay widgets

Container/renderer split:

```
packages/ui           → types, Zod config schema, pure renderer (no data fetching)
apps/web-streamwizard → editor settings panel + registry entry
apps/web-overlay      → data container (only if the widget needs live/private data)
```

Adding a widget:

1. `packages/ui/src/components/overlay/widgets/<name>/`: `*WidgetRenderer.tsx` and `*-widget-definition.ts`. Add the config schema to `src/overlay-schemas.ts` and export from `src/overlay-exports.ts`.
2. `apps/web-streamwizard`: a settings panel, and an entry in both files of `src/components/overlays/registry/`: `overlay-widget-data.ts` for what the widget is (library card, size, the items it adds) and `overlay-widget-registry.tsx` for its icon, canvas and panel. The panels use the editor's store, so the store and its helpers import only the data file; a test walks their imports.
3. `apps/web-overlay`: if data is needed, a container in `src/components/overlay/widgets/` (like `clips-widget-container.tsx`) registered in `OVERLAY_WIDGETS` (`src/components/overlay/live-overlay-canvas.tsx`). Static widgets need nothing here.
4. Twitch-backed data goes in `@repo/twitch-assets`; per-user widget state in `@repo/user-state`. A value that starts over with a new stream has a row in `user_state_definitions`; for the walking distance a trigger on `overlay_items` writes it when the widget is placed (`sync_walking_distance_rule`), so no app code has to.
5. The live events it listens to go in `OVERLAY_WIDGET_EVENTS` (`@repo/schemas/widgets/overlay-events`). ws-server sends an overlay link only the events its widgets use, so an event missing there works in the editor, which joins as the signed-in streamer, and never arrives on stream. A test in `@repo/ui` compares the list with the widgets' code.
6. An outside host it loads from (pictures, video, frames, APIs) goes in `@repo/schemas/widgets/content-hosts`. The content policies of all three web apps are built from that list, so the editor, the review preview and the stream allow the same things. A custom widget's frame gets less than the page around it: `buildWidgetSrcdoc` (`@repo/ui`) names what it may request and play.

A new alert setting is one entry in `ALERT_SETTINGS` (`packages/ui/src/components/overlay/widgets/alert/alert-presentation.ts`): the type, the save schema, the default, what is read from a stored alert and what "Use this look for all alerts" copies follow from it. Then add its field to `alert-presentation-fields.tsx`. Tests fail for a setting without a field, and for one that gets lost in a save.

The editor saves an overlay with one database function, `save_overlay_scene` (called through `@repo/supabase/queries/overlays/save-scene`): its size, items and groups all land, or none of them, and only when the overlay is still the one the save was worked out from. A new column of `overlay_items` has to be added to that function; the database test fails until it is.

The programs of the walking stats and auto switcher templates are source files in `packages/schemas/widget-programs/`, with a type check and tests. A script writes the migration from them (`packages/schemas/README.md`), and CI fails when the two differ. Never write a widget's JavaScript into a migration by hand.

The overlay page has `<base href="/">`: addresses on the page and in the custom widgets on it resolve from the overlay origin. So links and files on an overlay page start with `/`.

The editor scales the whole scene. Renderers use `zoom` only for hit-testing and handles, never for their own scale transform.
