# streamwizard-bot

The Twitch bot. It listens to everything that happens on a channel, answers chat commands and passes events on to the overlays.

## What it does

- **Chat commands:** someone types `!uptime`, the bot answers. The streamer makes them on the Commands page, and they work the same in Discord ([`@repo/commands`](../../packages/commands)). A change works within a minute, and a chat message gets one reply even when Twitch delivers it twice.
- **Events:** follows, subs, gifts, raids, cheers and more. It checks each one and saves what we need.
- **Overlays:** it sends every event to [`ws-server`](../ws-server), which passes it on to the overlays.
- **Roles for channel points:** somebody redeems a reward that gives a role in the streamer's Discord server. The bot saves that they should get it; [`rest-api`](../rest-api) puts the role on once they have linked their Discord account and are in the server.
- **Workflows:** raids, follows, subs, chat and more start a streamer's workflows. The bot hands those events to [`workflow-engine`](../workflow-engine), but only if the streamer has a workflow switched on for it. Off unless `REDIS_URL` is set.

## Where to find things

| Folder | What's inside |
|---|---|
| `src/handlers` | Which event goes where. Start at `eventHandler.ts` |
| `src/functions` | What happens for each event and command |
| `src/modules` | New code, one folder per domain. `chat-commands` answers the `!commands`, `timers` counts chat messages for timers that wait for chat, `queue` does `!join`, `!leave` and `!queue` |
| `src/lib` | Settings, logs and the connection to Twitch |
| `src/modules/workflows` | Handing events to the workflow engine |
| `src/modules/reward-roles` | Channel point rewards that give a Discord role |

The bot connects to Twitch itself. The only thing it serves is a health check on port `8030`.

## Run it

It needs a Twitch app and a [conduit](https://dev.twitch.tv/docs/eventsub/handling-conduit-events/), so it takes more setup than the other apps. All settings are in [`src/lib/env.ts`](./src/lib/env.ts). On the team, with Infisical, in the main folder:

```bash
bun dev --filter=@repo/streamwizard-bot
```
