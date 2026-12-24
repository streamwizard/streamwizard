# @repo/logger

Saves what happens on a stream (follows, subs, raids and so on) in the `stream_events` table. It also works out how far into the stream it happened, so the VOD timeline can show it in the right place.

It's only for stream events. For errors, use [`@repo/sentry`](../sentry).

## Use it

```typescript
import { streamEventsLogger } from '@repo/logger';

await streamEventsLogger.logTwitchEvent({
  broadcaster_id: '123456',
  event_type: 'stream.online',
  event_data: { ... },
  metadata: { ... }
});
```

## Where to find things

- `src/eventLogger.ts`: The core `StreameventsLogger` class managing inserts into the `stream_events` table.
- `src/event-data-allowlist.ts`: Which EventSub fields a `stream_events` row keeps, per event type. Event types missing from the list are not stored. When a reader (VOD timeline, activity feed, stats, credits or labels widget) needs a new field, add it there first.

## Viewer data, and how long we keep it

Twitch payloads name viewers, so the logger stores only the allow-listed fields, never the raw payload. Two `pg_cron` jobs limit how long it is kept:

- `purge-stream-event-text` clears free text (resub, cheer and chat notification messages, redemption input, ban reasons) after 30 days.
- `purge-data-past-retention` deletes `stream_events` rows after 180 days, with the other tables that have a period (`docs/compliance-workflows.md`, section 1.3).

This package reads no environment variables of its own; it uses the `@repo/supabase` service client.
- `src/index.ts`: Unified export for all logging utilities.
