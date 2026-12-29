# @repo/schemas

Shared [Zod](https://zod.dev/) schemas, and the types inferred from them, for data that crosses a boundary: Twitch EventSub payloads, ws-server frames, StreamWizard's own WS events, widget test fixtures and the auto switcher config.

## Entry points

There is no `.` entry. Import the file you need by subpath (`"./*": "./src/*.ts"`):

- `@repo/schemas/eventsub/<type>`: the Twitch EventSub payload schemas, one file per area: `automod`, `channel`, `channel-points`, `chat`, `conduit`, `drops`, `extensions`, `guest-star`, `moderate`, `polls-predictions`, `stream`, `user`, and `misc` (hype train, goals, charity, shoutouts, shield mode, shared chat). `eventsub/shared` holds the pieces they share (badges, users, message fragments, currency amounts).
- `@repo/schemas/streamwizard-events`: payloads of the `streamwizard.*` events (overlay geo and status, OBS instance lifecycle and scene changes, ingest stats, user state updates).
- `@repo/schemas/ids`: shared id checks: `guidSchema` / `isGuid` (database ids, route params), `uuidSchema` / `isUuid` (RFC UUIDs only), `snowflakeSchema` / `isSnowflake` (Discord ids).
- `@repo/schemas/discord-emoji`: `discordEmojiSchema`, one emoji that Discord takes on a button or in a list, and `emojiForDisplay`.
- `@repo/schemas/is-record`: `isRecord`, true for a JSON object and not for null or an array.
- `@repo/schemas/server-actions-key`: `serverActionsKeySchema`, the format of `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` for the Next apps' env schemas.
- `@repo/schemas/cms-preview-messages`: what the CMS editor and the draft preview in its pane tell each other with `postMessage`, and `readMessage`, which checks the window, the origin and the shape of one.
- `@repo/schemas/ws-server`: frames and `/internal/*` bodies ws-server receives, and the consumer feed it sends.
- `@repo/schemas/workflow-overlay`, `/overlay-live`: what workflows send to an open overlay: commands for a Workflow player, and changes to its other elements.
- `@repo/schemas/discord-webhook`: `DiscordWebhookUrlSchema`, a webhook address of Discord and nothing else.
- `@repo/schemas/discord-live`: the message that tells an open dashboard that a Discord server changed.
- `@repo/schemas/background-jobs`: what rest-api answers on `GET /internal/jobs`.
- `@repo/schemas/cms-stats`: the top links of a blog post or guide, written by rest-api and read by web-admin.
- `@repo/schemas/tailnet`: `isTailnetIpv4`.
- `@repo/schemas/ingest-host`, `/ingest-protocol`: checks an ingest address for the Live app and the OBS plugin, and the names of the ingest protocols.
- `@repo/schemas/platform-events`: the platform event tables (`PLATFORM_EVENTS`, groups, statuses), `PlatformEventType` and its helpers (`isPlatformEventType`, `platformEventMeta`, ...). Payload types are in `@repo/types/platform-events`.
- `@repo/schemas/twitch-scopes`: the Twitch OAuth scope sets per feature and `twitchScopesFor` / `missingTwitchScopes`.
- `@repo/schemas/auto-switcher/auto-switcher`: auto switcher thresholds, config row and status schemas.
- `@repo/schemas/auto-switcher/settings`: the new switcher's settings (place or own values), `resolveSettings` and `convertLegacyConfig` from the old columns.
- `@repo/schemas/auto-switcher/constants`: the places and sensitivity presets, their wording and the default chat notices, with no Zod at runtime (safe for marketing pages).
- `@repo/schemas/auto-switcher/form`: the switcher settings form schema and its defaults, the place-only form, and the row a save writes (`autoSwitcherFormToRow`, `autoSwitcherPresetToRow`), old columns included.
- `@repo/schemas/redact`: secrets and IP addresses in free text. `redact` (and `redactLine`, which cuts a long line first) takes them out before the text is stored or shown to staff; `holdsSecret` finds the ones that must not be in a text at all.
- `@repo/schemas/live-diagnostics`: `DIAGNOSTICS_REF` and `DIAGNOSTICS_FILE_NAME`, the reference id and the file names of a diagnostics bundle of the Live app.
- `@repo/schemas/widgets/<file>`: widget data and fixtures: `test-events` (the editor's Test buttons), `demo-events`, `simulator-steps`, `overlay-events` (which events each widget uses), `content-hosts` (the outside hosts widgets load from), `credits`, `stream-labels`, the Monaco declarations `editor-declarations` (generated) and `editor-lib-declarations`, and `session-token`: the token a custom widget's script gets for the widget API (derived by the page that embeds it, checked by web-overlay).

## Usage

```typescript
import { StreamOnlineEventSchema } from "@repo/schemas/eventsub/stream";

const result = StreamOnlineEventSchema.safeParse(rawPayload);
if (result.success) {
  // result.data is now fully typed and validated
}
```

## Scripts

- `bun run generate:widget-declarations` regenerates `src/widgets/editor-declarations.ts` from the schemas.
- `bun run widget-programs migration <slug> <timestamp>` writes the migration that puts a widget program in the database, `bun run widget-programs check` compares the two.

## Widget programs

`widget-programs/<slug>.js` is the JavaScript of the widget template with that slug (`overlay_widget_templates.js`). To change one:

1. Edit the `.js` file, never the SQL. It is plain JavaScript that runs in the widget's iframe as it is.
2. `bun test widget-programs`: a type check against the globals the widget editor declares, and what the widget does with events and saved state.
3. `bun run widget-programs migration <slug> <timestamp>`, with a timestamp newer than the newest migration. Commit both files.

A test and `db-check` fail when a source file differs from the newest migration that sets that program. The other widget templates (`alert-box`, `glow-backdrop`, `glow-frame`) are a few lines each and only in SQL; when you change one, move it here first.

This package reads no env variables and has no import-time side effects (`"sideEffects": false`).
