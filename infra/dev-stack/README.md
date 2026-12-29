# Run everything on your own computer

Two ways to start, from the main folder of the repo:

| Command | What it does |
|---|---|
| `bun run stack:dev` | Runs the apps from the source. Save a file and the app has it right away. |
| `bun run stack:build` | Builds the apps first and runs them like on the server. |
| `bun run stack:down` | Stops everything. Your data stays. |

You need Docker, the Supabase CLI, `bun`, `jq` and `infisical login`. The script starts the
database if it is off, adds new migrations and ends with a list of what works.

## What you get

| | Address | Reloads with `stack:dev` |
|---|---|---|
| Website | http://localhost:3000 | yes |
| Overlays | http://localhost:3001 | yes |
| Admin | http://localhost:3003 | yes |
| Database (Studio) | http://localhost:54323 | |
| rest-api, ws-server | ports 8080 and 8000 | yes |
| Twitch bot, workflow engine | ports 8030 and 8040 | yes |
| Discord bot, alert worker | no port | yes |
| Ingest server, auto switcher | UDP 7000, 5000, 8888 and 9000 | no, see below |
| Cloud OBS, only with `--obs` | http://localhost:3100 | yes |

The two Rust services don't reload. After a change:

```bash
infra/dev-stack/up.sh rebuild ingest
```

## The first time

1. Start the stack. If it says the database comes from another branch, run the command it
   shows. That **empties your local database**, after it made a backup in `.secrets/`.
2. Sign in on http://localhost:3000 with Twitch.
3. Make every account in your local database an admin, for http://localhost:3003:

```bash
docker exec supabase_db_streamwizard psql -U postgres -c "insert into user_roles (user_id, role) select id, 'admin' from users on conflict do nothing"
```

## Options

| | |
|---|---|
| `bun run stack:dev --obs` | Cloud OBS too. Needs an NVIDIA GPU and an [OBS image](../../apps/obs-instance-manager/README.md#running-the-whole-stack-on-a-dev-box-wsl2--docker-desktop). |
| `INGEST_HOST=<your address> bun run stack:dev` | A phone on your network can stream to the ingest server. |
| `bun run stack:build --no-build` | Start with the images from last time. |
| `infra/dev-stack/up.sh logs -f rest-api` | The log of one app. |
| `infra/dev-stack/status.sh` | Check again what works. |

The top of [`up.sh`](./up.sh) has the rest, such as other ports.

## Good to know

- It uses the dev settings in Infisical, so the bots are the real dev bots, and files go to the
  shared dev storage.
- The alert worker saves alerts in your local database and sends nothing.
- Stop `bun run dev` first: it uses the same ports.
- Not in here: the docs site and the Android app.
