# @repo/twitch-api

Our client for the [Twitch API](https://dev.twitch.tv/docs/api/). Every call to Twitch goes through here. It gets and renews the tokens for you, and waits when Twitch says we're going too fast.

## Use it

```typescript
import { TwitchApi } from "@repo/twitch-api";

const api = new TwitchApi(broadcasterId);
const stream = await api.streams.getStream();

console.log(stream ? `${stream.viewer_count} viewers` : "offline");
```

Each part of the Twitch API has its own client: `api.clips`, `api.videos`, `api.chat`, `api.polls`, `api.ads` and so on. The full list is in [`src/index.ts`](./src/index.ts).

Some reads take up to 100 ids in one call: `streams.getStreamsByIds`, `clips.getClipsByIds`, `subscriptions.getSubscribersAmong`, `moderation.getVipsAmong`, `moderation.getModeratorsAmong`, `search.lookupUsers` and `search.lookupGames`. With more ids, call them in chunks. They throw when Twitch doesn't answer, so an id that is missing from the result never stands for a failed call.

`followers.getFollowInfo` checks one follower (Twitch takes no list there), and `schedule.getUpcoming` reads what is planned on a channel.

## Settings

| Variable | What it is |
|---|---|
| `TWITCH_CLIENT_ID` | The id of the Twitch app |
| `TWITCH_CLIENT_SECRET` | Its secret |

User tokens come from the database, through [`@repo/supabase`](../supabase).

## Where to find things

`src/base-client.ts` sends the requests and adds the token. The other files hold one part of the Twitch API each.
