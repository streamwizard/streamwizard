# @repo/commands

One command for Twitch chat (`!socials`) and Discord (`/socials`). Both bots and the dashboard use this, so they can't disagree on what a command does or who may use it.

| File | What |
|---|---|
| `schema` | A command's settings, the row in `chat_commands` and back, `needsLink()` |
| `builtins` | The ready-made commands that say a text. One that does or looks up something is a workflow (`@repo/workflows/templates/ready-made`) |
| `values` | The values an answer can have |
| `match` | Reading `!name text` in Twitch chat, finding the command |
| `run` | Runs one: who may use it, linked account, cooldown, answer |
| `slash` | Which commands get a `/` in Discord, and how that looks |
| `who`, `twitch` | Who may use it, and what that asks Twitch (cached) |
| `messages` | What tells the Twitch bot that a command changed |
| `use-counter` | Counts how often each command is used and saves that once a minute, never who used it |
| `edit` | Adding, changing and removing a command from chat, for the workflow steps that do it (`command.add`, `command.edit`, `command.remove`) |

```ts
const run = createCommandRunner({ twitch, channelValues, viewerValues });
const result = await run({ command, all, userId, broadcasterId, person, personId, text });
if (result.kind === "answer") await send(result.text);
```

- `run` throws when Twitch or the database doesn't answer. Say "try again later" then, never "no".
- A command that needs to know who somebody is on Twitch gives `not_linked` for a Discord member who didn't connect their account. No cooldown starts.
- A command that starts a workflow gives an answer with `start`: the workflow, and the person's Twitch account when we know it. The bot hands that in with `commandUsed()` (`@repo/workflows/events/command`) before it says anything. It has no text of its own: `text` is "" then. When it can't be handed in, `start.giveBack()` ends the cooldown, so the next try works.
- The dashboard imports only `schema`, `builtins`, `values`, `match`, `messages` and `slash`. The rest needs a service-role client.
