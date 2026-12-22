<p align="center">
  <a href="https://streamwizard.org"><img src=".github/assets/banner.webp" alt="StreamWizard. Your stream, organized. Cloud OBS, overlays, clips and analytics. Open source." width="100%"></a>
</p>

<p align="center">
  <a href="https://discord.streamwizard.org"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white" alt="Join the Discord"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-9e7aff" alt="License: MIT"></a>
  <a href="./CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-9e7aff" alt="PRs welcome"></a>
  <a href="https://github.com/streamwizard/streamwizard/graphs/contributors"><img src="https://img.shields.io/github/contributors/streamwizard/streamwizard?color=9e7aff" alt="Contributors"></a>
</p>

<p align="center">
  <a href="https://streamwizard.org">Website</a> ·
  <a href="https://docs.streamwizard.org">Docs</a> ·
  <a href="https://streamwizard.org/roadmap">Roadmap</a> ·
  <a href="https://streamwizard.org/blog">Blog</a> ·
  <a href="https://discord.streamwizard.org">Discord</a> ·
  <a href="https://github.com/streamwizard/streamwizard/issues/new/choose">Report a bug</a>
</p>

**StreamWizard is a set of open source tools for Twitch streamers.** One Twitch login and one dashboard, instead of seven browser tabs and a Notion doc you stopped updating in March.

<p align="center">
  <img src=".github/assets/product.webp" alt="The StreamWizard dashboard with viewer stats from the last stream, next to the stream deck on a phone" width="100%">
</p>

## What you get

| Feature | What it does |
|---|---|
| 🎬&nbsp;**[Clips](https://streamwizard.org/clips)** | Every clip from your channel, synced for you and sorted into folders you name. |
| ✂️&nbsp;**[VOD&nbsp;clipping](https://streamwizard.org/vods)** | Follows, subs, cheers and raids marked on the timeline. Drag a selection and it's a real Twitch clip. |
| 🎨&nbsp;**[Overlays](https://streamwizard.org/overlays)** | Alerts, chat, goals, polls and more in one OBS browser source. Or build your own widget. |
| 📊&nbsp;**[Analytics](https://streamwizard.org/analytics)** | Your last stream minute by minute, and the hour it did best. |
| ☁️&nbsp;**[Cloud&nbsp;OBS](https://streamwizard.org/cloud-obs)** | Your own OBS in the cloud for IRL. You run the show from your phone. |

Cloud OBS is a paid plan, in invite-only beta. Everything else is free. See [pricing](https://streamwizard.org/pricing).

### Overlays

Pick widgets from the library, drag them into place and paste one link in OBS. No StreamWizard logo on your stream, ever.

<p align="center">
  <img src=".github/assets/overlays.webp" alt="Five overlay widgets: a hype train, a poll, a follow alert, a follower goal and an emote combo" width="100%">
</p>

### Cloud OBS for IRL

Your phone sends the video, the cloud does the heavy work. If your connection drops, the auto switcher shows your fallback scene until you're back.

<p align="center">
  <img src=".github/assets/irl.webp" alt="Your phone sends video over SRT or SRTLA to the ingest server, which sends it to cloud OBS, which streams to Twitch" width="100%">
</p>

## Get started

**Just want to use it?** [Connect Twitch](https://streamwizard.org) and you're in. The [docs](https://docs.streamwizard.org) walk you through it.

**Want to run the code?** You need [Git](https://git-scm.com), [Bun](https://bun.sh), [Docker](https://docs.docker.com/get-docker/) and the [Supabase CLI](https://supabase.com/docs/guides/cli).

```bash
git clone https://github.com/streamwizard/streamwizard.git
cd streamwizard
bun install
supabase start
cp .env.example apps/web-streamwizard/.env
```

Fill in three keys in that `.env`, then start the site:

```bash
cd apps/web-streamwizard
bunx next dev --port 3000
```

[CONTRIBUTING.md](./CONTRIBUTING.md#run-it-on-your-computer) says where to find the three keys, and how to sign in with Twitch locally.

> [!NOTE]
> There is no ready-made way to host all of StreamWizard yourself yet. This setup is for building and testing.

## What's in this repo

Everything. The site, the bots, the servers and the phone app live here together.

| Folder | What's inside |
|---|---|
| [`apps/`](./apps) | The things that run: website and dashboard, overlay player, API, bots, docs |
| [`packages/`](./packages) | Code the apps share |
| [`crates/`](./crates) | The streaming servers, in Rust |
| [`mobile/`](./mobile) | StreamWizard Live, our Android app (in development) |
| [`plugins/`](./plugins) | The OBS plugin for StreamWizard Live |
| [`infra/`](./infra) | Docker images, backups and server metrics |
| [`supabase/`](./supabase) | The database: migrations and tests |
| [`docs/`](./docs) | Docs for developers |

Built with [Bun](https://bun.sh), [Next.js](https://nextjs.org), [Hono](https://hono.dev), [Supabase](https://supabase.com), [Turborepo](https://turborepo.dev), [Rust](https://www.rust-lang.org) and [Kotlin](https://kotlinlang.org).

## Help out

You don't have to write code to help.

- **Found a bug?** [Open an issue](https://github.com/streamwizard/streamwizard/issues/new/choose), or tell us in [Discord](https://discord.streamwizard.org).
- **Got an idea?** Same places. Tell us what you want to do on stream, and we think along.
- **Want to write code?** Start with [CONTRIBUTING.md](./CONTRIBUTING.md). It works for your first pull request ever too.
- **Found a security problem?** Please don't post it in public. [SECURITY.md](./SECURITY.md) says how to reach us.

We also make [Minecraft challenges](https://github.com/streamwizard/minecraft-challenges) you can play on stream.

## License

[MIT](./LICENSE). The two OBS plugins ([`plugins/obs`](./plugins/obs) and [`infra/obs-cloud-container/plugin`](./infra/obs-cloud-container/plugin)) are GPL-2.0-or-later, because they link to OBS.

The code is free to use. The StreamWizard name and logo are not part of the license: if you publish your own version, give it your own name and logo. [docs/branding.md](./docs/branding.md#9-third-party-and-community-use) has the details.
