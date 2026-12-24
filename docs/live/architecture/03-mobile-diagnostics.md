### 3.5 Diagnostics and support (SWIRL-497)

The phone keeps an event log for every user and, only when the user turns it
on, more diagnostics. Nothing leaves the phone until the user taps Send on a
confirm screen, every time.

> The phone part is in `mobile/android`. The **Server** and **Staff view** parts are
> the design: `apps/rest-api` and `apps/web-admin` in this repo have no
> live-diagnostics code, table, bucket or retention job yet, so nothing here
> applies those limits, checks or deletions.

**Event log** (`stream/EventLog.kt`, SWIRL-126): the last 5000 redacted lines
(about 4 h live with heat lines), appended to `files/event-log.txt` and trimmed
when the file passes 10000 lines.

The app reads the saved log once at a start (SW-876). When its last `stream:`
line says `streaming`, the app went away during that stream, and Home says that
the last stream was cut off, with a way to the battery help. Showing it adds a
`stream: cut off` line, so the next start does not say it again. Trimming keeps
the `streaming` line of a stream that is longer than the log.

**"Record diagnostics"** (Settings > Account, off by default, saved; code in
`diagnostics/`). Off: nothing beyond the event log. On, from the next stream:
- the app's own logcat lines (`AppLogRecorder`, SWIRL-200) into
  `files/diagnostics/applog-*.txt`, 32 MiB per stream, 100 MiB in total;
- cell lines in the event log (`cell: level, rsrp, sinr`, on a level change,
  at most once a minute) and cell ids in `files/diagnostics/cell-ids.txt`
  (location data, with the location permission only);
- a crash handler writing redacted stack traces (newest 20 kept);
- Cloud OBS socket and scene switch lines (`obs: ...`).
Turning it off asks, then deletes `files/diagnostics/`.

**Send diagnostics to StreamWizard**: a confirm screen built fresh on every
open. One row per part with a switch, what is inside, size, time range and
"Show" (the exact redacted text). Parts: app and phone info, event log, app
logs (newest on), Android exit reasons, crash reports, settings (allow-list,
no keys), phone state, networks (no SSIDs, IPs or MACs), location (cell ids
and GPS route, off every time), frame traces (only with the developer switch
"Big files in diagnostics", off every time). Every file is redacted
(`AppLogFormat.redact`), gzipped to a temp file and sent in one multipart
`POST /api/live/diagnostics`. Over 25 MiB is refused on the phone. No
background retry: a failure shows "Try again", which is a new tap. The
answer is a reference `SWD-XXXX-XXXX` the user quotes to support.

**Server** (`apps/rest-api/src/modules/live-diagnostics/`;
contract in `docs/live/dev/diagnostics-upload-contract.md`): Supabase auth and
Live access, rate limit 3/hour and 10/day per user checked before the body is
read, 25 MiB body, 64/200 MiB decompressed, a secret scan (srt URLs,
Bearer/Basic, JWTs, the user's own keys and session secrets) that refuses
with 422. Files go to the private bucket `live-diagnostics`, a row to
`public.live_diagnostics`; only a strong admin reads them (RLS). Kept 30
days (hourly retention job); deleting the account deletes them.

**Staff view** (web-admin, "Live diagnostics", and a tab on each user page;
`docs/web-admin.md`): a bundle page `/live-diagnostics/SWD-…` with a "What
happened" summary, a timeline (phone event log plus server events: sessions,
feed state, auto-switcher decisions incl. failed and skipped ones,
`live_api_error`, Cloud OBS events), charts per session with feed-down bands,
the phone files and the server logs (Loki container logs found by user id,
session ids and wire ids; Cloud OBS log files from the node, redacted there,
when the node manager has routes for them). Every shown text is redacted again,
and the admin log keeps who opened what; times are in the viewer's time zone. Loki
and Alloy run in the local full stack only (30 days); production InfluxDB
retention decides how far back the server data goes.
