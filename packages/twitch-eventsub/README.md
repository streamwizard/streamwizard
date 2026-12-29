# @repo/twitch-eventsub

Receives live events from Twitch ([EventSub](https://dev.twitch.tv/docs/eventsub/)): follows, subs, raids, chat and more. It keeps the connection open and reconnects when it drops. Every three minutes it asks Twitch whether each shard still sends to its own socket; after two times "no" it connects that shard again.

## Use it

```typescript
import { ConduitShardManager } from "@repo/twitch-eventsub/shard-manager";

const shards = new ConduitShardManager(handlers, { conduitId, shardCount: 1 });
```

`handlers` says what to do for each kind of event. [`apps/streamwizard-bot`](../../apps/streamwizard-bot) shows how it's used for real.

## Entry points

- `@repo/twitch-eventsub`: the receiver for one shard, `WebSocketCloseCode` and EventSub types.
- `@repo/twitch-eventsub/shard-manager`: `ConduitShardManager`, which runs one receiver per shard, and `parseShardIds`.
- `@repo/twitch-eventsub/receiving-broadcaster`: `extractReceivingBroadcasterId(eventType, condition, event)`, which picks the channel a notification belongs to. The subscription condition wins; body fields are a fallback (raids use `to_broadcaster_user_id`, user-scoped events fall back to `user_id`). Used by both EventSub consumers (streamwizard-bot and rest-api), so they always agree.
- `@repo/twitch-eventsub/subscriptions`: `CONDUIT_SUBSCRIPTIONS` and `WEBHOOK_SUBSCRIPTIONS` (what every connected channel subscribes to, and over which transport), `buildNeededEventSubscriptions(...)` for one channel's create bodies, and `eventSubWebhookCallback(apiUrl)`. web-streamwizard creates them on login; web-admin's /eventsub and /users pages compare against them. Imports only types, so it is safe in a Next bundle.

This package reads no env variables.

## Scripts

- `bun run scripts/generate-widget-event-docs.ts` regenerates `apps/docs/widgets/api/events.mdx`, the list of events a custom widget gets. Run it after a change to the subscriptions or the event schemas; a test fails until you do. Another one fails until the editors' test panel (`@repo/schemas/widgets/demo-events`) has the same events.
