# Diagnostics upload contract (SWIRL-497)

The phone app (StreamWizard Live) sends a diagnostics bundle to the rest-api
only when the user taps Send on the confirm screen. One request per tap, no
background retry.

The rest-api side is `apps/rest-api/src/modules/live-diagnostics/`. Staff read a
bundle in web-admin under **Live diagnostics** (`apps/web-admin/src/lib/live-diagnostics/`).

## Request

`POST /api/live/diagnostics`

- `Authorization: Bearer <Supabase access token>` (same as `/api/live/*`).
- `Content-Type: multipart/form-data`.
- Parts:
  - `meta`: JSON (`application/json`):
    ```json
    {
      "app_version": "1.4.0 (140) release",   // <= 60 chars
      "device": "samsung SM-S928B",           // <= 80 chars
      "android": "15 (SDK 35)",                // <= 40 chars
      "note": "Stream died at the bridge",     // optional, <= 500 chars
      "includes_location": false,
      "files": [
        { "name": "event-log.txt.gz", "kind": "event-log", "from_ms": 1766000000000, "to_ms": 1766007200000 }
      ]
    }
    ```
  - One part per file in `meta.files`, form field name = file name, body =
    gzip of UTF-8 text. Each file part must carry a `filename=` in its
    Content-Disposition (any value), else Bun parses it as text and the
    server answers 400.
- File name: `^[a-z0-9][a-z0-9._-]{0,80}\.(txt|jsonl)\.gz$`, unique, 1 to 20 files.
- `kind`, one of: `info`, `event-log`, `app-log`, `exit-reasons`, `crash`,
  `settings`, `phone-state`, `networks`, `location`, `frame-trace`.
  `location` is allowed only when `includes_location` is true.
- `from_ms` / `to_ms`: optional epoch ms of the first and last line. A
  `from_ms` after `to_ms` is stored as null: the app reads an app log's start
  from the local time in its file name, so after a flight west or the end of
  summer time it can come out later than the end.

## Limits

- Request body: 25 MiB, checked after the sign-in, the rate limit and the
  access check, so a refused phone doesn't have to send it all. The `meta`
  part: 64 KiB. Decompressed: 64 MiB per file, 200 MiB in total
  (reading stops at the cap).
- Rate limit per user: 3 per hour, 10 per day.

## Responses

- `201 {"ref": "SWD-7K3M-Q9XA"}`: stored. `ref` = `SWD-` + 8 Crockford
  base32 chars (no I, L, O, U) as two groups of 4, from a CSPRNG.
- `400 {"error": "..."}`: bad meta, missing or extra part, bad name or kind, or
  another content type than `multipart/form-data` (that one is answered before
  the body is read, and doesn't count for the rate limit).
- `401`: not signed in. `403`: no StreamWizard Live access.
- `413`: over a size limit.
- `422 {"error": "...", "file": "<name>"}`: a file looks like it holds a
  secret: an srt/srtla URL, a Bearer/Basic credential, a JWT, or one of the
  user's own. Those are their stream keys (the server only has a hash, so it
  looks for the first characters of a key and compares the hash of what is
  there), output keys, the secrets of open sessions, Cloud OBS passwords and
  SRT passphrases that aren't letters only. `file` is the name of the file, or
  the `meta` field it is in: `note`, `device`, `app_version` or `android`.
  Nothing stored.
- `429` with `Retry-After` seconds.
- `500`: nothing stored (or cleaned up).

All responses `Cache-Control: no-store`. The server never logs file contents
or the note.

## Storage

- Private Supabase storage bucket `live-diagnostics`:
  `<user_id>/<ref>/<file name>` (still gzip, and always stored as
  `application/gzip`, the only type the bucket takes).
- Table `public.live_diagnostics`: `id`, `ref` (unique), `user_id` (FK to
  users, on delete cascade), `created_at`, `expires_at` (created + 30 days),
  `app_version`, `device`, `android`, `note`, `includes_location`,
  `files` (jsonb: name, kind, size_bytes, from_ms, to_ms), `size_bytes`.
- Only the service role reads and writes the table and the bucket; a signed-in
  account can't, staff included. web-admin checks for staff and keeps in its
  admin log who opened what.
- Retention: an hourly rest-api job deletes expired rows and their objects, and
  objects older than an hour without a row (an upload that failed halfway).
  Deleting an account deletes its bundles (objects too).
