# @repo/user-state

Values an overlay or a workflow remembers for a streamer, like a death counter. This is the only place that writes them.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/user-state` | `createUserStateService({ client, broadcast })`: channel values (`user_states`). Reads, saves, adds, flips and removes one, keeps its settings, and tells the overlays about it |
| `@repo/user-state/viewer` | `createViewerStateService({ client, broadcast })`: viewer values (`viewer_states`), one per viewer for a key the streamer made. Needs a service role client |

## Good to know

- Every write goes through a database function, so two at once both count. After that it is pushed to the streamer's overlays. A push that fails is only logged: the row is what counts.
- "Can go below 0" (`allow_negative`): when it is off, a database trigger saves a number below 0 as 0, whoever writes it. A channel value without settings can go below 0. A viewer value can't, unless its settings say so.
- Pass `{ opId }` on a write that may be retried, like a workflow step. A second write with the same id changes nothing and gives back the value as it is now. Op ids need the service role.

## Settings

It reads no settings itself. The app passes in the database client and the function that tells the overlays.

## Who uses it

`rest-api`, `streamwizard-bot`, `discord-bot`, `web-overlay`, `web-streamwizard`, `workflow-engine` and `@repo/commands`.
