# @repo/work-loop

A background loop for the Bun services: do a round of work, wait, do it again, and stop quickly at a shutdown.

```ts
import { startWorkLoop } from "@repo/work-loop";

const loop = startWorkLoop({
  intervalMs: 30_000,
  pass: (signal) => sendDueAnnouncements(client, signal),
  onError: (error) => reportError(error, "discord-bot announcements: scheduler"),
});

loop.wake(); // next pass now, for example when a new row comes in
await loop.stop(); // in shutdown: ends the wait and lets the pass in progress finish
```

- Two passes never run at the same time. The wait starts when a pass is done.
- A pass that throws is reported, and the loop goes on after the wait.
- A pass that works through a list checks `signal.aborted` between items.

It reads no settings (env variables). Used by discord-bot and alert-worker.
