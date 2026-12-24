# @repo/workflow-intake

Hands events to the workflow engine's `workflow-events` queue (BullMQ in the engine's Redis). Used by every service that receives events workflows can start on: the bot (EventSub notifications), rest-api (`stream.online` / `stream.offline` from its webhook) and discord-bot (what happens in a streamer's Discord server).

```ts
import { createLiveWorkflowIntake } from "@repo/workflow-intake/live";

// null when redisUrl is unset: the service runs without workflows.
const intake = createLiveWorkflowIntake({ redisUrl: env.REDIS_URL, client: supabase, source: "rest-api" });

await intake?.send(notification); // a raw EventSub notification (mapped with @repo/workflows/events/twitch)
await intake?.submit(userId, event); // a neutral event the caller built, for the user whose channel it is (Discord: @repo/workflows/events/discord)
await intake?.handIn(userId, event); // the same for discord-bot, which keeps the live workflows itself: no lookup, false when the queue didn't take it
await intake?.close();
```

- Only events some switched-on workflow of that streamer listens to become a job; which event types those are is cached 30 s per user.
- Never throws into the caller. Failures go to Sentry (`workflows.intake`), at most once an hour per kind.
- Job ids are `eventJobId(event)`, so a redelivered event is dropped by BullMQ.
- With `botUserId`, chat from the bot and the streamer is remembered for 5 minutes (`@repo/workflows/sent-chat`), so the engine can see that a message it has no answer for did arrive.
- `@repo/workflow-intake/intake` is the pure part (no Redis), for tests.
