# @repo/commands

One command for Twitch chat (`!socials`) and Discord (`!socials` and `/socials`). Both bots and the dashboard use this, so they can't disagree on what a command does or who may use it.

| File | What |
|---|---|
| `schema` | A command's settings, the row in `chat_commands` and back, `needsLinkFor()` |
| `builtins` | The default commands. A new one is one entry here |
| `actions` | What a default command does before it answers (title, game, clip, shoutout) |
| `values` | The values an answer can have |
| `match` | Reading `!name text`, finding the command |
| `run` | Runs one: who may use it, linked account, cooldown, counting, answer |
| `slash` | Which commands get a `/` in Discord, and how that looks |
| `who`, `twitch` | Who may use it, and what that asks Twitch (cached) |
| `edit` | `!cmd add / edit / remove` |

```ts
const run = createCommandRunner({ twitch, channelValues, viewerValues, editCommands });
const result = await run({ command, all, userId, broadcasterId, person, personId, text, useId });
if (result.kind === "answer") await send(result.text);
```

- `run` throws when Twitch or the database doesn't answer. Say "try again later" then, never "no".
- A command that needs to know who somebody is on Twitch gives `not_linked` for a Discord member who didn't connect their account. Nothing counts and no cooldown starts.
- A command that starts a workflow gives an answer with `start`: the workflow, and the person's Twitch account when we know it. The bot hands that in with `commandUsed()` (`@repo/workflows/events/command`) before it says anything. It has no text of its own: `text` is "" then.
- The dashboard imports only `schema`, `builtins`, `values`, `match` and `slash`. The rest needs a service-role client.
