# @repo/twitch-assets

Everything from Twitch that an overlay widget needs: badges, emotes, polls, goals, ads, credits.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/twitch-assets` | Badges, cheermotes, users, games, emotes (7TV, BTTV and FFZ too), and the live data for polls, predictions, goals, labels, ads and credits |
| `@repo/twitch-assets/request` | `answerSharedResource`: the lookups the overlay route and the signed-in route share, with input checks and cache headers. The route checks who is asking |

Things that rarely change (badges, emotes, games) are kept in memory for a while. Live numbers never are. How long is in `src/cache.ts`.

## Settings

It reads no settings (env variables).

## Who uses it

`web-overlay`, `web-streamwizard` and `streamwizard-bot`.
