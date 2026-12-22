# @repo/user-state

Values an overlay or a workflow remembers for a streamer, like a death counter. This is the only place that writes them.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/user-state` | `createUserStateService({ client, broadcast })`: saves a value and tells the overlays about it |

## Settings

It reads no settings itself. The app passes in the database client and the function that tells the overlays.

## Who uses it

`rest-api`, `streamwizard-bot` and `web-overlay`.
