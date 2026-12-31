<p align="center">
  <img src=".github/assets/banner-contributing.webp" alt="Contributing to StreamWizard. Your first pull request starts here." width="100%">
</p>

Thanks for helping out. Never opened a pull request before? That's fine, this guide starts from zero.

Stuck? Ask in [Discord](https://discord.streamwizard.org). No question is too basic.

- [Ways to help](#ways-to-help)
- [Run it on your computer](#run-it-on-your-computer)
- [Find your way around](#find-your-way-around)
- [Make a change](#make-a-change)
- [Check your work](#check-your-work)
- [Open a pull request](#open-a-pull-request)
- [Change the database](#change-the-database)
- [Good to know](#good-to-know)

## Ways to help

| You want to | Do this |
|---|---|
| Report a bug | [Open an issue](https://github.com/streamwizard/streamwizard/issues/new/choose), or tell us in Discord |
| Suggest a feature | Tell us in Discord, or open an issue |
| Fix the docs | Edit the page in [`apps/docs`](./apps/docs) and open a pull request |
| Write code | Pick a [good first issue](https://github.com/streamwizard/streamwizard/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22), or ask in Discord what needs doing |

Planning something big? Tell us in Discord first, so you don't build something we're already working on.

## Run it on your computer

### 1. Install the tools

| Tool | What it does |
|---|---|
| [Git](https://git-scm.com/downloads) | Keeps track of code changes |
| [Bun](https://bun.sh/docs/installation) | Installs packages and runs the apps |
| [Docker](https://docs.docker.com/get-docker/) | Runs the local database |
| [Supabase CLI](https://supabase.com/docs/guides/cli) | Starts and stops that database |

### 2. Get the code

Click **Fork** on [the repo page](https://github.com/streamwizard/streamwizard). That gives you your own copy. Then:

```bash
git clone https://github.com/YOUR-USERNAME/streamwizard.git
cd streamwizard
git remote add upstream https://github.com/streamwizard/streamwizard.git
bun install
```

### 3. Start the database

Make sure Docker is running.

```bash
supabase start
```

The first time takes a few minutes. It also creates all tables. This database only lives on your computer, so you can't break anything of ours.

You can look inside it at [127.0.0.1:54323](http://127.0.0.1:54323).

### 4. Fill in three keys

```bash
cp .env.example apps/web-streamwizard/.env
```

Open that `.env` and fill in:

| Key | Where it comes from |
|---|---|
| `SUPABASE_PUBLIC_KEY` | `supabase status`: the publishable (or anon) key |
| `SUPABASE_SECRET_KEY` | `supabase status`: the secret (or service_role) key |
| `TOKEN_ENCRYPTION_KEY` | Run `openssl rand -hex 32` |

Never commit a `.env` file. Git ignores them already.

### 5. Start the site

```bash
cd apps/web-streamwizard
bunx next dev --port 3000
```

Open [localhost:3000](http://localhost:3000). You should see the StreamWizard homepage.

### 6. Sign in with Twitch (only for the dashboard)

The dashboard needs a Twitch app of your own. It's free.

1. Create an app in the [Twitch developer console](https://dev.twitch.tv/console). Use `http://localhost:54321/auth/v1/callback` as the OAuth Redirect URL.
2. Put its client id and secret in `apps/web-streamwizard/.env`, as `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`.
3. Make a second file called `.env` in the main folder of the repo, with the same two values under these names:

   ```bash
   SUPABASE_AUTH_EXTERNAL_TWITCH_CLIENT_ID=
   SUPABASE_AUTH_EXTERNAL_TWITCH_SECRET=
   ```

4. Restart the database: `supabase stop`, then `supabase start`.

### Other apps

Each app reads the `.env` in its own folder, so copy the file there first.

| App | Command, inside its folder | Opens at |
|---|---|---|
| `apps/web-overlay` | `bunx next dev --port 3001 --experimental-https` | https://localhost:3001 |
| `apps/ws-server` | `bun --hot src/index.ts` | ws://localhost:8000 |
| `apps/docs` | `bun run dev` | http://localhost:3004 |

The API, the bots and the admin app need more keys than these. Ask in Discord if you want to work on one of them.

> [!NOTE]
> `bun dev`, `bun dev:main` and the `dev` script of most apps get their keys from our [Infisical](https://infisical.com), which only the StreamWizard team can use. Use the commands above instead.

## Find your way around

This is a monorepo: one repo with many apps. You'll probably only touch one or two folders.

| I want to change | Look in |
|---|---|
| The website or dashboard | [`apps/web-streamwizard`](./apps/web-streamwizard) |
| What viewers see on stream | [`apps/web-overlay`](./apps/web-overlay) and [`packages/ui`](./packages/ui) |
| The user docs | [`apps/docs`](./apps/docs) |
| The Twitch bot | [`apps/streamwizard-bot`](./apps/streamwizard-bot) |
| The Discord bot | [`apps/discord-bot`](./apps/discord-bot) |
| The API | [`apps/rest-api`](./apps/rest-api) |
| Live events between apps | [`apps/ws-server`](./apps/ws-server) |
| Database tables or queries | [`supabase/`](./supabase) and [`packages/supabase`](./packages/supabase) |
| The phone app, ingest server or OBS plugin | [`docs/live`](./docs/live/README.md) |

Every app and package has a README. For the rules behind the code, read [ARCHITECTURE.md](./ARCHITECTURE.md). [docs/](./docs/README.md) lists everything else.

## Make a change

Start from the newest `staging`:

```bash
git fetch upstream
git checkout -b fix/the-thing-you-fix upstream/staging
```

Name your branch `<type>/<short-name>`. Types: `feat`, `fix`, `chore`, `refactor`, `docs`, `perf`, `ci`.

Then save your work in commits:

```bash
git add path/to/the/file
git commit -s -m "Add clip sorting by view count"
```

- **Add files by name**, not with `git add .`, so nothing sneaks in.
- **Start with a verb:** "Add", "Fix", "Remove". Put the app in front if it helps: `rest-api: fix clip sync`.
- **Use `-s`.** It adds a line that says you wrote this and may share it under our license (the [Developer Certificate of Origin](https://developercertificate.org)).
- **Writing text for users?** Read [the tone of voice](./docs/tone_of_voice.md) first. Changing how something looks? Read [the branding guide](./docs/branding.md).

## Check your work

Run these in the main folder before you open a pull request. GitHub runs them too.

```bash
SKIP_ENV_VALIDATION=true bunx turbo run check-types lint test --filter='...[upstream/staging]'
bun run check:dupes
.github/scripts/file-length.sh upstream/staging
```

The first one checks types, runs lint (in the web apps) and runs the tests of everything you changed. A lint warning is fine, an error isn't. The second one looks for copied code. The third one looks for files over 400 lines, in what you committed.

Changed Rust, Android or the OBS plugin? The commands for those are in [ARCHITECTURE.md](./ARCHITECTURE.md#checking-your-work).

## Open a pull request

```bash
git push origin fix/the-thing-you-fix
```

1. Go to your fork on GitHub and click **Compare & pull request**.
2. Set the base branch to **`staging`**. Pull requests to `main` or `production` can't be merged.
3. Say what you changed, why, and how you tested it. Add a screenshot if it's something you can see.
4. Click **Create pull request**.

**What happens next**

- A maintainer reads it and may ask for changes. Push them to the same branch and the pull request updates itself.
- A review can take a few days. No answer after a week? Leave a comment.
- After the merge it goes to `staging` first. When it works there, it goes to `main` and then to `production`, where streamers use it.

## Change the database

Need a new table, column or function?

1. Make the change in your local [Supabase Studio](http://127.0.0.1:54323) and try it out.
2. Turn it into a migration file:

   ```bash
   supabase db diff -f your_migration_name
   ```

3. Every new table needs row level security and its policies in that same file. See the [migration rules](./.claude/rules/architecture/database-migrations.md).
4. Test it, and commit the new file in `supabase/migrations/`:

   ```bash
   bun run test:db
   ```

GitHub runs the migration on our databases after the merge. You never have to touch those.

Pulled new code with new migrations? `supabase migration up --local` adds them to your database.

## Good to know

**Twitch webhooks are off on your computer.** Twitch only sends them to HTTPS addresses, so you won't get `stream.online`, `stream.offline` and `channel.update` locally. Events that come in over a WebSocket work as normal.

**Settings go through `env.ts`.** Each app checks its settings in one file. Use `env` from there instead of `process.env`.

**License.** Your code is shared under [MIT](./LICENSE), like the rest of the repo. Code in `plugins/obs` and `infra/obs-cloud-container/plugin` is GPL-2.0-or-later.

**Be nice.** We have a short [code of conduct](./CODE_OF_CONDUCT.md).
