# web-streamwizard

The StreamWizard website and the dashboard streamers log into. Most of the product lives here. It's a [Next.js](https://nextjs.org) app.

## What's in it

- **Clips and folders:** every clip from the channel, sorted the way you like.
- **VODs:** a timeline with the follows, subs and raids on it, to cut clips from.
- **Overlay editor:** build a scene and get one link for OBS. [`web-overlay`](../web-overlay) shows it on stream.
- **Analytics:** viewers and stream history.
- **Cloud OBS:** start your own OBS in the cloud and run it from your phone.
- **IRL:** what you need to stream from your phone.
- **Workflows:** when something happens on stream, do something.
- **Chat commands:** your own commands for Twitch chat and Discord.
- **Discord bot:** add our bot to your own server and set it up.
- **Media:** your own images, sounds and videos for overlays.
- **Public pages:** the homepage, pricing, blog and guides.

## Where to find things

| Folder | What's inside |
|---|---|
| `src/app/(public)` | Pages everyone can see |
| `src/app/(auth)` | Signing in |
| `src/app/(protected)` | The dashboard |
| `src/components/<feature>` | The components of each feature |
| `src/actions` | Server actions: everything that saves something |

Database queries are not in this app. They live in [`packages/supabase`](../../packages/supabase). The rules for pages, actions and components are in [web-apps.md](../../.claude/rules/architecture/web-apps.md).

## Good to know

Twitch webhooks are off on your computer, because Twitch only sends them to HTTPS addresses. So `stream.online`, `stream.offline` and `channel.update` don't arrive locally. Events over a WebSocket do.

## Environment

Every variable is in [`src/lib/env.ts`](./src/lib/env.ts). `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (optional) also has to reach the Docker build: it keeps server action ids the same, so a tab that was already open still works after a deploy. Setup is in [`docs/dokploy-deploy.md`](../../docs/dokploy-deploy.md).

`NEXT_PUBLIC_OBS_PLUGIN_SOURCES` (optional, `on` by default): with `on`, a new Cloud OBS shows your feed with the StreamWizard plugin when its OBS has it, and with an SRT source when it doesn't. `off` always takes the SRT source. It is built into the pages, so a change needs a new build.

`ANDROID_APP_CERT_SHA256` (optional) names the certificates of the Android app, so a phone opens the app for its sign-in link. How to get the value is in the [app's README](../../mobile/android/README.md#sign-in-link).

## Run it

Copy `.env.example` here as `.env` and fill in the keys ([how](../../CONTRIBUTING.md#4-fill-in-three-keys)). Then, in this folder:

```bash
bunx next dev --port 3000
```

Open [localhost:3000](http://localhost:3000). On the team, with Infisical: `bun dev --filter=@repo/web-streamwizard` in the main folder.

To open it from another device, like your phone, set `DEV_ALLOWED_ORIGINS` to the addresses you use, with commas in between. Next.js blocks all others.
