# web-overlay

What your viewers see on stream. You build a scene in the dashboard ([`web-streamwizard`](../web-streamwizard)), and this app shows it in OBS as a browser source. It's a [Next.js](https://nextjs.org) app.

## How it works

1. OBS opens the link of your overlay. The page is `src/app/[overlayId]/page.tsx`.
2. The server loads the scene (`src/lib/overlay-loader.ts`). OBS can't sign in, so the link itself is the key.
3. The page connects to [`ws-server`](../ws-server) and reacts to follows, subs, chat and the rest, live.

**Widgets have two halves.** How they look is in [`packages/ui`](../../packages/ui), shared with the editor. Where they get their data is here.

**Clips play straight from Twitch.** No video goes through this app.

**Workflows can change the overlay while it's open:** show, hide or change an element. The page follows them over the socket (`src/components/overlay/live-overlay-canvas.tsx`) and loads its elements again after a lost connection.

The rules for widgets and overlay data are in [web-apps.md](../../.claude/rules/architecture/web-apps.md).

## Environment

Every variable is in [`src/lib/env.ts`](./src/lib/env.ts). `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (optional) also has to reach the Docker build: it keeps server action ids the same, so an overlay that is already open in OBS still works after a deploy. Setup is in [`docs/dokploy-deploy.md`](../../docs/dokploy-deploy.md).

## Run it

Copy `.env.example` here as `.env` and fill in the keys ([how](../../CONTRIBUTING.md#4-fill-in-three-keys)). Then, in this folder:

```bash
bunx next dev --port 3001 --experimental-https
```

Open [https://localhost:3001](https://localhost:3001). It uses HTTPS, so your browser warns you about the certificate the first time. The start page is empty: open the link of an overlay. On the team, with Infisical: `bun dev --filter=@repo/web-overlay` in the main folder.

To open it from another device, like a second PC with OBS, set `DEV_ALLOWED_ORIGINS` to the addresses you use, with commas in between. Next.js blocks all others.
