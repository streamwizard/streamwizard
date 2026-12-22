# @repo/logger

Centralized logging system for StreamWizard, specializing in tracking Twitch events and system-wide audit logs.

## 🚀 Overview

The logger package provides a consistent interface for recording events across all services. It directly integrates with Supabase to store logs for historical analysis and real-time monitoring.

## 🛠 Features

- **Twitch Event Logging**: Standardized methods for recording online/offline events, follows, subs, and more.
- **Auto-Calculated Offsets**: Automatically calculates `offset_seconds` from the start of a stream for accurate event placement.
- **Provider Agnostic**: Designed to support multiple providers (though currently focused on Twitch).
- **Type Safe**: Integrated with database types to ensure log consistency.

## 🏁 Usage

```typescript
import { streamEventsLogger } from '@repo/logger';

await streamEventsLogger.logTwitchEvent({
  broadcaster_id: '123456',
  event_type: 'stream.online',
  event_data: { ... },
  metadata: { ... }
});
```

## 📂 Key Components

- `src/eventLogger.ts`: The core `StreameventsLogger` class managing inserts into the `stream_events` table.
- `src/event-data-allowlist.ts`: Which EventSub fields a `stream_events` row keeps, per event type. Event types missing from the list are not stored. When a reader (VOD timeline, activity feed, stats, credits or labels widget) needs a new field, add it there first.

## 🔒 Viewer data and retention

Twitch payloads name viewers, so the logger stores only the allow-listed fields, never the raw payload. Two daily `pg_cron` jobs limit how long it is kept:

- `purge-stream-event-text` clears free text (resub, cheer and chat notification messages, redemption input, ban reasons) after 30 days.
- `purge-stream-events` deletes `stream_events` rows after 180 days.

This package reads no environment variables of its own; it uses the `@repo/supabase` service client.
- `src/index.ts`: Unified export for all logging utilities.
