# @repo/discord-bot-client

How our web apps ask the [Discord bot](../../apps/discord-bot) to do something at once: post a message, forget a cached setting, leave a server. Everything that has to be kept is saved in the database first, so a call that fails never undoes a save.

## What you can import

| Import | What it gives you | Used by |
|---|---|---|
| `@repo/discord-bot-client` | `createDiscordBotClient`. Server only: the build fails when a page's browser code imports it | web apps |
| `@repo/discord-bot-client/contract` | The paths, what the bot accepts, what it answers and the reasons it can say no | web apps and the bot |

```ts
const bot = createDiscordBotClient({ baseUrl: env.DISCORD_BOT_INTERNAL_URL, authorization: serviceAuthHeader });

const result = await bot.publishMessage(guildId, messageId, { channelId });
if (!result.ok) return { success: false, error: result.error };
```

- A call never throws. It answers `ok` with the bot's data, `refused` with a `code` and a sentence for the user, or `unreachable` when there is no answer it can use. After `unreachable` the bot may still have done it.
- What isn't in the contract (a wrong key, a crash, an answer with a field missing) goes to Sentry, and the user gets a plain sentence.
- **Check first that the server belongs to the user.** The token names one server or one viewer and the bot refuses any other, but it can't know whose server it is.
- `callGuild` is for the staff routes of our own server. Only web-admin may call them.

The bot and the web apps deploy apart from each other, so a new field is optional on the side that reads it.

## Settings

It reads none. The app gives the bot's address and the function that signs a call, usually `serviceAuthHeader` from [`@repo/service-token`](../service-token). Without one of them every call is `unreachable` and nothing is sent.

## Who uses it

`web-admin` (`src/lib/discord/bot-bridge.ts`) and `web-streamwizard` (`src/server/discord/servers/bot.ts`). The bot imports only `/contract`.
