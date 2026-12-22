# web-admin — internal admin dashboard

`apps/web-admin` (port 3003, `dev:admin`, Doppler config `dev_web_admin`) is the internal ops app. Since the admin-page migration it carries **all** product-admin tooling; `apps/web-streamwizard` has no admin routes left.

## Access model

- Sign-in: Twitch OAuth via Supabase (own cookie/domain — separate session from the main app), then an authenticator-app code.
- Gate: `src/lib/auth/admin-session.ts` (`getAdminSession()` / `requireAdminSession()`) is the single decision point. It requires a `user_roles` row with `role = 'admin'` (service-role lookup) **and** a strong session (see "Second factor" below). Non-admins land on `/no-access`; admins with a weak session land on `/auth/verify` or `/auth/setup`.
- `src/proxy.ts` applies the same rule before any page renders, and `src/app/(monitor)/layout.tsx` and `src/app/obs-desktop/layout.tsx` (bare full-screen popup outside the group) both call `requireAdminSession()`.
- A refused **page** request is redirected and takes its own address along as `?next=`, so the admin comes back to it after Twitch and the authenticator code. `src/lib/auth/return-path.ts` checks that address at every stop: only pages of the admin itself, never the sign-in pages.
- A refused **server action** gets a short plain-text answer instead: 401 signed out, 403 for a missing second factor or no admin role, 503 when Supabase didn't answer. Next's action caller throws that text, and `signInProblemOf()` (`src/lib/auth/sign-in-problem.ts`) says which one it was. The content editor then shows a banner with a sign-in link in a new tab (it ends on `/signed-in`), keeps the text in the browser, and saves again when its tab gets focus or within 30 seconds.
- When Supabase Auth or the role lookup **doesn't answer**, nobody gets in, but nobody is signed out either: pages answer 503 "Can't check your sign-in right now" on the same address.
- Every server action re-checks through `src/lib/auth/admin-context.ts` (`requireAdmin()`, `requireAdminContext()`, `tryAdminContext()`), built on `assertAdmin()` (`src/lib/auth/assert-admin.ts`) — actions are their own POST endpoints, the layout guard doesn't cover them. It applies the same rule and refuses with `Not signed in` / `Not authorized` / `Verification required`, or "Can't check your sign-in right now" when Supabase didn't answer.
- Calls to obs-instance-manager's `/admin/instances/*` go through server actions in `src/actions/nodes/obs.ts` for the same reason: that service checks the JWT and the role, not the second factor.
- In the database, admin RLS policies use `public.is_strong_admin()`: the admin role **and** `aal2`.
- The old `app_metadata.is_admin` JWT claim is no longer read anywhere; `user_roles` is the single source of admin truth.

## Second factor

Twitch alone is one factor. A session is **strong** when `aal === 'aal2'`: the admin entered an authenticator-app (TOTP) code after the Twitch redirect. Helpers live in `packages/supabase/src/auth/session-strength.ts`.

Passkeys were removed in SW-483. They are a Supabase beta, and GoTrue lets any signed-in session register one, so a stolen Twitch session could add its own passkey and sign in with it. TOTP is a real MFA factor: once an admin has a verified one, GoTrue refuses to enrol another factor unless the session is already `aal2`.

| State after sign-in | Where the admin lands |
|---|---|
| Strong session | dashboard |
| Weak, has a TOTP factor | `/auth/verify` — enter the code |
| Weak, no TOTP factor | `/auth/setup` — forced enrolment |

`/security` (in the user menu at the bottom of the sidebar) shows the connected authenticator. It can't be removed there: it is the only second factor.

TOTP enroll + verify must be on in every environment (local `supabase/config.toml`, staging and prod in the dashboard under Authentication → Multi-Factor). Passkeys must be off (Authentication → Passkeys).

**Lost phone**: another admin removes the authenticator on the user's page (`/users/<id>`, Authentication card), or in the Supabase dashboard, Authentication → Users → the admin → delete their TOTP factor. Their next Twitch sign-in lands on `/auth/setup`.

## Navigation

The sidebar has five groups and 19 items (`src/lib/nav/nav-config.ts`). Sub-pages are tabs at the top of their page, not sidebar items; the tab row is drawn by the `(monitor)` layout from the same config, so adding a tab is one line there.

| Group | Item | Route | Tabs |
|---|---|---|---|
| Home | Dashboard | `/overview` | |
| Support | Tickets | `/discord/tickets` | Queue, Stats, Settings |
| Support | Users | `/users` | |
| Support | Widget review | `/widget-library` | |
| Content | Posts | `/content` | |
| Content | Media | `/content`, `/content/[id]`, `/content/[id]/revisions` | Blog posts and guides. **List**: search, filter (type, status, author, category), sort, trash with restore; *New blog post* / *New guide* / *New challenge* start blank or from a template (*Release post*, *How-to guide*, ...) and create a draft credited to the admin's own author profile when there is one. **Duplicate** (list and `⋯` menu) copies the saved draft into a new one through `cms_duplicate`: text, sections, images, authors, categories, tags, related posts and SEO texts, with "(copy)" after the title. The address, canonical URL, noindex, featured, pin, the comments switch, schedule, review, comments and revisions stay with the original. **Editor**: Tiptap body (headings H2–H4, lists, quotes, callouts, code blocks, tables, links, images from Media with inline alt text, YouTube/Twitch embeds), guide sections, and a sidebar that stays in view on wide screens: a readiness line (opens Checks), **Outline** (every heading; click to jump there, the current one is marked), details, SEO, guide fields **Checks** (what blocks publishing, accessibility) and, once a post has been on the site, **Performance** (views, readers, how many got to 75%, reading time and the most clicked links of the last 30 days). Revisions, *Save version* (also Ctrl/Cmd+S), *Find and replace* (also Ctrl/Cmd+H) and the trash sit in the `⋯` menu next to Publish. Writing: one formatting toolbar for the whole post (it works on the last text you clicked into), a small menu on selected text (bold, italic, link, H2, H3), images pasted or dropped straight into the text (the upload dialog opens with the file, asking only for alt text), images resized by dragging either side or with S/M/L/Full (stored as `size`, a percentage of the text column, 25–99; full width stores nothing) and placed left, centre or right (`align`, `left`/`right`; centred stores nothing; no text wraps around them, so phones read the same), with alt text and caption in the small bar that shows while an image is selected, a link dialog that searches your posts, guides and this page's headings, guide sections that fold (with a word count each), tone checks under *Worth a look* (em dashes, more than one `!`, stacked emoji, filler words from `docs/tone_of_voice.md`), a search result preview in the SEO tab, and on wide screens a side-by-side preview that reloads after every save (needs `CMS_ADMIN_URL` on web-streamwizard). Revisions has *Compare* per row: each changed field, red for that version and green for the draft, with heading levels spelled out. Everything autosaves into the working copy through `cms_save_draft` (one transaction, `lock_version` check: a second tab's save pauses autosave and asks for a reload). The live site doesn't change here. **Revisions**: a save first keeps the draft it replaces, credited to whoever wrote it, when that isn't in the list yet and someone else is saving, the last save was over 5 minutes ago, the newest revision is over 10 minutes old or most of the text is about to go; *Save version* always writes one, restore puts a revision back into the draft and keeps the replaced state. The draft as it is now isn't in the list. **Preview** opens the saved draft on the site for an hour; the link button makes shareable links (1 h, 24 h, 7 d; shown once, only the hash is stored) with an optional *What's it for?*, and lists the ones that still work: who made each, until when, and when it was last opened (a time only, at most one write per 10 minutes, link previews by chat apps not counted), with *Turn off* and *Turn off all*. Links the editor makes for itself (Preview and the side-by-side pane, `purpose = 'editor'`) aren't in that list; the open pane keeps extending its own. rest-api deletes ended links once a day: the editor's a day after they ended, shared ones after 30 days. All of them open `/preview/[token]` on web-streamwizard (needs `CMS_SITE_URL`), with a second page at `/preview/[token]/sharing`: the draft's card in a list, its share card with the real image (and a note when the picked social image can't be used) and its search result. The side-by-side pane switches between them with *Page* and *Sharing*. **Publish** saves, re-runs the Checks on the server and puts the saved draft live through `cms_publish` (a live post shows **Update** instead, with *Small fix* to keep the public "Updated" date); the arrow menu has **Unpublish** (back to draft) and **Archive**, both confirmed first, and an archived post has *Publish again* and *Back to drafts*. **Schedule…** (same menu, drafts) picks a time in the admin's timezone after the same checks; a scheduled post shows *Publish now*, *Change the time…* and *Cancel the schedule*, and the rest-api scheduler (`services/cms-scheduler.ts`, 30 s tick) publishes it on the scheduling admin's behalf. If it can't (say its only author was removed) it goes back to a draft with a *Schedule failed* badge and a `content.schedule_failed` event. A slug change on a live post keeps the old URL working (308). Every move refreshes the site's cached pages right away and writes a `content.*` platform event (log group *Blog and guides*); the trash does too |
| `/content/media` | |
| Content | Authors | `/content/authors` | |
| Content | Topics | `/content/categories` | Categories, Tags (`/content/tags`) |
| Discord | Announcements | `/discord/announcements` | |
| Discord | Messages | `/discord/messages` | |
| Discord | Event log | `/discord/logs` | Log, Routing (`/discord/logs/settings`) |
| Discord | Server settings | `/discord` | Overview, Welcome, Activity tracking, Go-live, Permissions |
| Monitoring | Alerts | `/alerts` | Active, History, Rules, Notifications |
| Monitoring | API | `/http` | |
| Monitoring | EventSub | `/eventsub` | |
| Monitoring | WebSocket | `/ws` | Metrics, Live feed, Rooms, Topology |
| Monitoring | Database | `/supabase` | Health, App data (`/database`) |
| Infrastructure | OBS nodes | `/obs` | Fleet, Manage (`?tab=manage`) |
| Infrastructure | Ingest servers | `/ingest` | Fleet, Live (`?tab=live`), Manage (`?tab=manage`) |
| Infrastructure | VMs | `/vms` | |
| Infrastructure | Apps | `/apps` | |
| Infrastructure | Traefik | `/traefik` | |
| Infrastructure | Backups | `/backups` | |

- **Counters** next to Tickets (waiting for a reply), Alerts (firing, not silenced) and Widget review (pending) come from `GET /api/nav-counts`, polled every 45 s.
- **New version notice**: an open tab asks `GET /api/version` when it gets focus (at most once a minute) and every 15 minutes, and shows "A new version of the admin is out." with a *Reload* button when another build answers (`src/components/layout/new-version-notice.tsx`). The build id is made in `next.config.ts` on every build.
- **Phones** (below 768px) get a bottom bar: Home, Tickets, Alerts, Users, More. "More" opens the full menu as a drawer.
- **Breadcrumb**: group, item and tab come from the nav config; a detail page adds its own level by rendering `<PageCrumb label href />` (`src/lib/nav/crumbs.tsx`). On phones the header shows the last level plus a back arrow.
- **Header controls** (range, refresh, bandwidth) only show on pages whose nav entry lists them under `controls`.
- Route URLs are stable: other apps link in (the Discord bot posts `/discord/tickets/{number}`).
- **Search** (the header button, or Ctrl/Cmd+K) jumps to any page or tab, a post by anything in it, a ticket by number, or a user by name, email or Twitch name (`src/components/layout/command-palette.tsx`). Empty, it lists the last five posts opened in this browser. It can start a new post and open the trash; publishing isn't in it, because its checks have to be on screen.
- **Dashboard** (`/overview`): what needs attention, one status chip per subsystem (read from the alert engine's state, so it agrees with `/alerts`), live streamers and Cloud OBS load, who is live, shortcuts. Logic in `src/lib/overview/overview.ts`, loading in `src/lib/overview/overview-data.ts`.
- **Desktop-only tools**: the message builder, the WebSocket live feed, the topology graphs and `/obs-desktop` show a notice below 768px and are not mounted there (`src/components/shared/page/desktop-only.tsx`).
- **Shared page building blocks** live in `src/components/shared/` (`page/` for the page frame, `charts/` for chart pieces): `PageHeader`, `StatGrid` / `ChartGrid`, `DataList` (a table that becomes cards when narrow), `FilterPanel`, `SaveBar`, `ResponsiveDialog` (a drawer on phones). New pages should start from these. The plan behind the layout is `docs/admin-redesign-plan.md`.

## Pages

| Route | What it does |
|---|---|
| `/overview`, `/http`, `/eventsub`, `/database`, `/supabase`, `/ws/*`, `/alerts/*` | Monitoring (InfluxDB via `@repo/metrics`, alerting config) — pre-existing |
| `/obs` | Two tabs in the page (`?tab=`, no extra routes). **Fleet**: stats, one node list (registry state, health probe and latest metrics merged; a node missing from one source still shows, with blanks), running instances linking to the instance page, history charts. **Manage** (`?tab=manage`): register/edit/delete GPU nodes, claim-token install command |
| `/obs/[nodeId]` | Node detail: hardware card, live metrics stream, instance table (start/stop/remove/desktop), 24h history charts |
| `/obs/[nodeId]/instances/[instanceId]` | Instance detail, tabbed: **Overview** (details incl. RAM limit, CPU quota, shm, config template, storage used/quota + live metrics), **Metrics history** (per-instance InfluxDB series), **Auto Switcher** (edit the owner's switcher config, hold/release scene override) |
| `/ingest` | Three tabs in the page (`?tab=`, no extra routes). **Fleet**: stats, one node list (registry state, health probe, latest host metrics), history charts. **Live** (`?tab=live`): monitor socket status, fleet bandwidth, one streams list (socket and polled metrics joined per stream; loss and retransmit turn amber at 0.5% and red at 2%), node bandwidth. **Manage** (`?tab=manage`): register/edit/delete SRT/SRTLA boxes, claim-token install command |
| `/apps`, `/apps/[env]/[app]`, `/apps/server` | Every app on the Dokploy server, from the Telegraf that runs on it (bucket `webserver`). **List**: the server's load, then one row per app per environment (health, CPU, memory, network, container starts in 24 h, requests, errors, response time); other projects on the server sit folded under "Other", without status colours. An app in `EXPECTED_APPS` (`packages/metrics/src/apps-model.ts`, shared with the alert rules) keeps its row when Telegraf has nothing on it. **App page**: charts plus the containers of the last 24 hours with exit codes, which is where a restart or an OOM kill shows. **Server page**: CPU, memory, swap, disk, network, OOM kills. Only the production Influx org has the bucket, so staging and local say "No server data in this environment" and query nothing. Each read fails on its own: the page names the ones that did not answer and leaves those numbers blank. **Alerts**: the `app.*` and `server.*` rules (`packages/alerting/src/rules/apps.ts`) read the same data from the prod alert-worker: app down, crashed, killed for memory, restart loop, failing healthcheck, memory above its budget; server disk, out of memory, Telegraf silent. A stop counts as a deploy, and never alerts, when a newer container of the app was already running. Staging apps are not watched unless the switch rule `app.watch_staging` is enabled on `/alerts/rules` (staging is not always on); when watched they stay at warn |
| `/traefik` | What Traefik counts about the requests it passes on, from the same Telegraf and bucket as `/apps`. A filter row picks the environment (`?env=`; production by default, "All" for every app on the server). **Right now** (last 5 minutes): share of 5xx answers, share of slow requests (over 1.2 s), share of 4xx answers, request rate, bytes out, open connections, then one row per app with the one in trouble on top. **Over the header's range**: error share, speed bands, requests per protocol, bytes in and out, and a table of which app answered with which error code. **Whole proxy**: open connections and requests per entrypoint, not filtered. Response time is shown as speed bands (under 0.1 s, to 0.3 s, to 1.2 s, to 5 s, over 5 s) because Traefik's histogram has only those four steps: a real p95 needs finer steps in `traefik.yml`. The bands and the slow share count HTTP only; a WebSocket stays open for minutes. Readers: `packages/metrics/src/queries/traefik-queries.ts`; the maths is in `packages/metrics/src/traefik-model.ts`. Charts and the error table refresh from `/api/metrics/traefik`. Same empty states as `/apps`. No alert rules read this data yet |
| `/users`, `/users/[id]` | Everyone with an account: search, filter and sort; a row menu with **Grant access**; a user page with an **Actions** menu (grant access, ban or lift ban, make or remove admin, unlink Discord, resync EventSub, delete account) and tabs for Overview, Plans, EventSub, Tickets, Discord and Activity. Plans (product subscriptions, independent of Stripe) are granted from the row menu or the Actions menu and edited or revoked on the user's **Plans** tab |
| `/subscriptions` | Gone as a page: redirects to `/users?filter=paying` (the "Has a plan" filter), which lists the same people the old grants screen showed with a live plan |
| `/widget-library` | Moderation queue for community widget submissions (sandboxed iframe previews) |
| `/discord/messages`, `/discord/messages/[id]` | Discord messages built visually (banners + embeds, themes, drag to reorder). A server has as many as it likes, each with a name and any text or announcement channel. Draft autosaves to `discord_built_messages`; **Publish** has the bot send or update the message, **Delete** has it remove the message from Discord too. The builder is `MessageBuilder` from `@repo/ui/message-builder`, the data model, limits, presets and starting templates are `@repo/discord-message` |
| `/discord/announcements`, `/discord/announcements/[id]` | One-off announcements for the Discord: a simple form (title, text, colour, image, one link button, a ping: nobody, @everyone, @here or a role) next to a Discord-style preview. Rows live in `discord_announcements` with a status (`draft`, `scheduled`, `posting`, `posted`, `failed`). **Post now** has the bot send it, or edit the message in place (no second ping); **Post later** sets a time and the bot's scheduler (30 s tick, conditional claim) sends it; **Delete** removes it from Discord too. The shape, limits and Discord payload are `@repo/discord-message`'s `announcement` module |
| `/content/media` | Images for blog posts, guides and author avatars (`cms_assets`, R2 prefix `cms/`). Upload asks for alt text (or **Decorative**) first; the browser re-encodes and resizes the image (at most 2560 px wide; animated files and AVIF keep their pixels, and an animated file can be 2 MB at most), PUTs it straight to a presigned R2 URL, and the server checks the stored file before confirming and stores it with a cache lifetime of a year. A deleted image can stay in the CDN's cache that long; purge its URL in Cloudflare if it has to go at once. Thumbnails come from `/_next/image`, for `NEXT_PUBLIC_CDN_URL` + `/cms/` only. Search looks for every word in the original file name and the alt text; edit alt text, copy URL; **Used in 3 places** lists every post and author with the image, the spot (cover, share image, text, section, live version, old versions) and a link. It comes from `cms_asset_places`, the same list that decides what may be deleted, so a new place that can hold an image goes in there. **Delete** shows on images nothing uses, and as *Delete anyway* on images only old versions have: restoring such a version leaves the image out. An upload is looked up first by the SHA-256 of the file as it was picked (`cms_assets.fingerprint`): a known one offers *Use it* or *Upload anyway*. Images from before the fingerprint aren't recognised. **Replace** gives an image another file everywhere, old versions included: the id and alt texts stay, no post gets a new version or a conflict, and live pages refresh. The new file has its own key (files are cached for a year); the old one goes 30 days later, by rest-api. Alt edits reach live posts on their next Update |
| `/content/authors`, `/content/authors/[id]` | Public author profiles: name, slug, role, bio, avatar (from Media), social links (https, checked per platform), optional private link to a StreamWizard account. Soft delete (posts keep the credit) and restore |
| `/content/categories`, `/content/tags` | Topics shared by blog posts and guides. Categories have a description and an order; tags can be merged into another tag, on live posts too. Deleting either takes it off its posts, not the posts away |
| `/content` | Posts, guides and challenges. **Search** (`cms_search_content`) looks at the title, slug, tags, categories, authors, excerpt, summary and all text, guide sections included. Every word has to match, parts of words count, accents and capitals don't. The best match comes first (*Sort* changes that), with the piece of text and the guide section it is in. A pasted link, an old slug or an id finds its post. The trash is searched on its own. A draft nobody put anything in goes there by itself after a day (rest-api, `modules/cms/empty-drafts.ts`). **Views** above the list are links with the filters in them (`src/lib/cms/list-views.ts`): All, My drafts (your author profile is on them; not shown without one), Needs review, Scheduled, Changed since publish (the same rule as the *Unpublished changes* badge) and Trash. **Views, 30 days** shows how often a post was opened and how many of its readers got to 75% of the text; `rest-api` counts that once a day in PostHog (see its README), the line under the list says when |
| `/obs-desktop?nodeId&instanceId&name` | Popup with an instance's OBS desktop: our header and controls around the node's Selkies viewer in an `<iframe>` (`CloudOBSViewer` in `@repo/obs-web`; opened from node/instance pages) |
| `/content/[id]/revisions`, `/content/[id]/revisions/[revisionId]` | A post's versions, 50 per page, with who each one is credited to, and *Compare* with the draft: every setting and block that differs, struck through for that version and underlined for the draft. Formatting, links, both pictures of a swapped image, table cells and moves are named. The comparison is `@repo/cms/diff`; `src/lib/cms/revisions/` adds the settings and the names |

## How it talks to obs-instance-manager

Base URL is always the node's `api_url`, resolved server-side (never from the query string — the URL gets tokens/tickets attached).

REST (Supabase JWT in `Authorization: Bearer`, verified against Supabase JWKS on the node; admin routes additionally check the role via rest-api `GET /api/obs-nodes/users/:userId/is-admin`):

- `GET /health` — node health badges / fleet table / alert probes
- `POST /instances` — create instance (from node detail)
- `POST /admin/instances/:id/start|stop`, `DELETE /admin/instances/:id`
- `POST /admin/ws-ticket`, `POST /admin/instances/:id/ws-ticket` — mint single-use ~30s WS tickets

WebSocket (ticket in query string, minted immediately before every connect):

- `/admin/metrics/stream` — host + per-container metrics (Twitch-EventSub-style envelope)
- `/admin/instances/:id/obsws` — obs-websocket proxy; powers the Auto Switcher tab's scene pickers. Password is the instance's OBS WS password, decrypted server-side (`getInstanceObsWsPasswordAdminAction`).

Framed page (ticket in the URL fragment, `#token=`, never sent to a server):

- `/admin/instances/:id/selkies/` — the instance's Selkies viewer (OBS desktop with audio and two-way clipboard), shown in an `<iframe>` on `/obs-desktop`, so the Selkies client runs on the node's origin, never the admin's. The popup first probes the page with `HEAD` (no ticket) until OBS is up, then mints a ticket and frames it. The Selkies client presents the ticket on its API calls and WebSockets; the node checks it and the admin role on every connect, allows reconnects for 2 minutes after a disconnect, and adds the viewer's own basic auth upstream, so the browser never holds an OBS password. No cookie.
- The node's page carries a relay that pairs with `/obs-desktop` over `postMessage` (only for origins in the node's `PANEL_ORIGIN`) and passes mute, volume and Actual size through. Copy and paste is Selkies' own (Ctrl+C / Ctrl+V in the frame). When the viewer session dies (2 minutes offline, or the 12-hour cap) it tells the popup, which mints a new ticket and loads a new frame. Against a node without the relay the popup shows the frame without controls; Reconnect still works. Protocol: OIM's `docs/PANEL_INTEGRATION.md`.
- `frame-src` in `src/lib/csp.ts` allows `https://*.streamwizard.org` for this.

**CORS and framing**: start/stop/remove, ticket mints and the viewer's readiness probe are browser-side fetches from the web-admin origin. The node's `PANEL_ORIGIN` must list the admin origin, for CORS and so the viewer relay pairs with it.

## Auto Switcher editing

Config is **per user** (`obs_auto_switcher_configs`, one row per user), not per instance — the instance page edits its *owner's* row. Admin actions (`src/actions/nodes/auto-switcher.ts`) use the service-role client after `assertAdmin()`, then push the row through ws-server `POST /internal/broadcast` so the engine reacts in ~1s. Without `WS_SERVER_URL` and a ws-server credential (`WS_SERVICE_SIGNING_JWK`) the push is skipped and the engine's 60s DB reconcile picks the change up instead.

Scene pickers populate only while the instance's OBS is running (obsws session); the form saves fine without it — scenes are stored by uuid, names are display-only.

## Links between posts

Unpublish, archive and trash first list the posts that link to the one that goes (`cms_linked_from`: bodies, guide sections, tables and challenge steps, on the site and in drafts, also through an old address), and the editor's Details tab shows the same list under *Linked from*. It never blocks: a lookup that fails says so and the button works. Full addresses count when their host is that of `CMS_SITE_URL`. Pages in code and the docs that link to a guide by hand are in `PINNED_GUIDES` (`@repo/cms`).

The Checks look up where a post's own links to our posts lead (`load-link-targets.ts`), in the editor and again on the server when publishing or scheduling. A link to a post that doesn't exist blocks. One to a draft, a scheduled, archived or trashed post is a warning, and so is an old address, which *Update link* replaces in the text. The scheduler doesn't check links when it publishes.

## Environment (Doppler, per config)

| Var | Required | Purpose |
|---|---|---|
| `INFLUXDB_URL/TOKEN/ORG` | yes | metrics source, and where `cms_event` is written (failed saves and conflicts in the CMS, counts only), so the token needs write access to the `rest-api` bucket (org per env, buckets fixed in `packages/metrics/src/buckets.ts`; the `webserver` bucket behind `/apps` exists in the prod org only) |
| `SUPABASE_URL`, `SUPABASE_PUBLIC_KEY`, `SUPABASE_SECRET_KEY` | yes | auth + service-role |
| `STREAMWIZARD_API_URL` | yes | embedded in node install commands (`/obs`, `/ingest`) |
| `TOKEN_ENCRYPTION_KEY` | yes | encrypt/decrypt OBS WS passwords — **must be byte-identical to web-streamwizard's** |
| `WS_SERVER_URL`, `WS_SERVICE_SIGNING_JWK` | no | ~1s auto-switcher config pushes (fallback: 60s reconcile), socket revokes, and the live monitor on `/ws/live`, `/ws/rooms`, `/ws/topology` and `/ingest` (web-admin signs a 60-second `monitor` token per dial; ws-server needs this app's public key in `WS_SERVICE_JWKS`) |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ASSETS_BUCKET`, `NEXT_PUBLIC_CDN_URL` | no | banner image uploads in the Discord message builder (`discord-banners/` prefix) and Content section images (`cms/` prefix, presigned PUT from the browser: the bucket's CORS must allow this app's origin). Without them banners use theme images only and Media can't upload. The bot needs the same `NEXT_PUBLIC_CDN_URL`: it only attaches uploads that start with it |
| `CMS_SITE_URL`, `CMS_REVALIDATE_SECRET` | no | `CMS_SITE_URL` is web-streamwizard's origin: preview links point there, and Content section changes refresh its cached pages (`POST {url}/api/revalidate`, secret shared with web-streamwizard). Without the secret saves still land and the site catches up within the hour; without the URL there are no preview links. A refresh the site doesn't confirm goes into `cms_revalidate_queue` (publish, unpublish and trash put theirs there first and delete it once confirmed); rest-api retries it (same two vars there). Posts that go on, change on or come off the site (the trash included) are pinged to IndexNow by the site, on production only, except the ones marked noindex |
| `CMS_ADMIN_URL` (on web-streamwizard) | no | The admin's origin. Lets `/preview/[token]` be framed by it (CSP `frame-ancestors`, those routes only) for the editor's side-by-side preview. Unset: previews can't be framed, everything else is unchanged |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | no | Keeps server action ids the same across builds, so a tab opened before a deploy can still save after it. Needed at build time: see `docs/dokploy-deploy.md` |
| `SENTRY_DSN`, `ALERT_*`, `DISCORD_BOT_TOKEN`, `TELEGRAM_*` | no | observability + alert routing |

## Known gaps / roadmap

- **Files tab**: obs-instance-manager only has user-scoped file routes (`/instances/:id/files*`, ownership-checked). Admin file management needs `/admin/instances/:id/files*` mirrors (incl. `/download`, plus the upload body-size exemption in the manager's `index.ts`).
- **No container logs**: a `GET /admin/instances/:id/logs` (or WS tail) on the manager would enable a log viewer.
- **Create-for-user**: `POST /instances` creates under the caller; provisioning an instance *for* a user needs an admin variant with a target `user_id`.
- **Live switcher status card**: the engine publishes status into the user's ws-server room; admin subscription to another user's channel needs a ws-server change.
- **Widget approval cache**: approving a widget no longer revalidates the user-facing `/dashboard/widget-library` cache (cross-app revalidation impossible); entries appear on next request.
