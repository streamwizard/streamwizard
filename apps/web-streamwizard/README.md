# web-streamwizard

The dashboard streamers actually log into. Clips, folders, overlays, analytics — the whole product lives here. Built on the Next.js App Router.

## What it does

- **Clips & folders** — organize your highlights by game, date, or vibe instead of whatever order Twitch dumped them in.
- **Overlay editor** — build and arrange overlay scenes that the OBS app (`web-overlay`) renders live.
- **Analytics** — viewer counts and stream history, in plain numbers.
- **Twitch connection** — OAuth, EventSub subscription registration, token handling.

## How it's wired

- **Route groups** — `(auth)` (public login + OAuth callback), `(protected)` (the authenticated dashboard), `(public)` (marketing/public pages), and `api/` (endpoints the overlay app reads).
- **Mutations** — every write goes through a Server Action in `src/actions/`. No ad-hoc API layer.
- **Database** — never queried directly. All `.from()` calls live in `@repo/supabase/queries/*`.

See [`.claude/rules/architecture/web-apps.md`](../../.claude/rules/architecture/web-apps.md) for routing, server actions, page metadata, components and the overlay-widget breakdown.

## Development notes

**EventSub webhook subscriptions are skipped in development** (`NODE_ENV=development`). When `checkEventSubscriptions` runs on login, only conduit (WebSocket) subscriptions register. Webhook subscriptions (`stream.online`, `stream.offline`, `channel.update`) are skipped because Twitch requires HTTPS for webhook delivery — which your local HTTP setup doesn't have.

## Environment

Every variable is in [`src/lib/env.ts`](./src/lib/env.ts). `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (optional) also has to reach the Docker build: it keeps server action ids the same, so a tab that was already open still works after a deploy. Setup is in [`docs/dokploy-deploy.md`](../../docs/dokploy-deploy.md).

## Running locally

From the repo root (see the root [README](../../README.md) and [CONTRIBUTING](../../CONTRIBUTING.md) for full setup):

```bash
bun dev --filter=@repo/web-streamwizard
```

Then open [http://localhost:3000](http://localhost:3000).

To open the dev server from another device (a phone on your network), set `DEV_ALLOWED_ORIGINS` to a comma-separated list of the hosts you use, for example your machine's LAN address. Next blocks dev requests and HMR from any other origin; `127.0.0.1` is always allowed.
