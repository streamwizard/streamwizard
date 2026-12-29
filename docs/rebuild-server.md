# Rebuilding the web server

For when the server with the apps is gone, or has to move. One server runs the
site, the overlays, the admin app, the APIs, the bots and the metrics, for
production and staging, all through [Dokploy](https://dokploy.com).

Nothing on it is the only copy of something users made. The settings of the apps
do live on it, in Infisical, so keep its backup outside the server:

| What | Where it is | After losing the server |
|---|---|---|
| Accounts, overlays, workflows | Supabase | Still there |
| Files | Buckets outside the server | Still there |
| Settings and secrets of the apps that still have a `DOPPLER_TOKEN` | Doppler | Still there |
| Settings, secrets and signing keys in Infisical | Infisical on the server | Put back from its backup, see below |
| The settings in Dokploy | Your last export, see below | Put back |
| Workflow steps that were waiting | Redis on the server | Gone. New ones start normally |
| Charts and server history | InfluxDB on the server | Gone. The charts start empty |

## Before it happens

**Keep the Dokploy settings outside the server.** There are two exports, and
they do different things:

- **A list to read,** made every night by
  [`infra/dokploy/export-settings.sh`](../infra/dokploy/export-settings.sh):
  for each app the branch, the Dockerfile, the domains, the volumes, the
  networks and the names of its variables. No values, so no secrets.

  1. In Dokploy: Settings > Profile > **API/CLI Keys**, make a key with rate
     limiting off. This key can change everything in Dokploy, so keep it on the
     server itself.
  2. Copy the script to the server as `/usr/local/bin/export-dokploy-settings`.
     It needs `jq`.
  3. Put `DOKPLOY_URL=http://localhost:3000` and `DOKPLOY_API_KEY=…` in
     `/root/dokploy-export.env`, with `chmod 600`.
  4. In `/etc/cron.d/dokploy-export`, with a folder that exists and that
     something copies off the server:

     ```
     37 3 * * * root set -a; . /root/dokploy-export.env; /usr/local/bin/export-dokploy-settings /srv/dokploy-settings 2>&1 | logger -t dokploy-export
     ```

  5. The next day, check that the file is there, **outside** the server.

- **A file to import,** made by hand: in Dokploy, open a project and choose
  **Export project** (0.31 has it). It holds the secrets too, encrypted with a
  passphrase you choose. Make a new one after you change settings. The file goes
  next to the backups, the passphrase in the password manager.

**Keep a backup of Infisical outside the server.** It takes two things, and one
is worth nothing without the other:

- A daily dump of its Postgres database. Dokploy can make it (**Backups** of the
  Compose service).
- `ENCRYPTION_KEY` and `AUTH_SECRET` from its **Environment** in Dokploy. Put them
  in the password manager. They are not in the dump.

**Know that you can get in** without the server: the server provider, the DNS
provider, Tailscale, GitHub, Doppler, Supabase and the password manager.

## Rebuild it

### 1. The server

1. Install a fresh Linux server and let it update itself. Sign in with a key,
   not a password.
2. In the firewall, open 80 and 443 to everyone, and nothing else. SSH and port
   3000, the Dokploy panel, only for you.
3. Install Tailscale and give the server the tags the old one had. The admin app
   reaches the ingest nodes through it.
4. Install Dokploy as [its guide](https://docs.dokploy.com/docs/core/installation)
   says. That also installs Docker, and Traefik for the certificates.
5. Give the logs a maximum size and set up the weekly clean-up:
   [Disk](./dokploy-deploy.md#disk-old-images-build-cache-and-logs). Do it now,
   because the maximum only counts for containers made after it.

### 2. Dokploy

1. Make the admin account, with two-factor sign-in.
2. Connect GitHub, so a push starts a deploy.
3. Make the networks the apps expect:
   `docker network create --driver overlay --internal --attachable workflows-prod`,
   and the same for `workflows-staging`. Then `logs-prod` and `logs-staging`,
   without `--internal`.
4. Bring back the settings:
   - **With a file to import:** **Import project**. It brings back the apps with
     their variables, domains, volumes and network settings. Dokploy names what
     isn't in it: the connection to GitHub (choose it again for each app),
     schedules, backups, and what was in the volumes.
   - **With only the list:** make each app by hand from it. The
     [deploy guide](./dokploy-deploy.md) explains the fields.
5. Bring back Infisical before any app: Dokploy reads the settings from it at a
   deploy, and apps that sign with a key in Infisical can't call each other
   without it.
   1. Deploy only its Postgres and restore the dump.
   2. Start Infisical with the **same** `ENCRYPTION_KEY` and `AUTH_SECRET`. With
      other ones it can't read a single secret.
   3. Point its DNS record to the new server, sign in and open a few secrets.
   4. In Dokploy, **Settings > Secrets**, check the provider of each environment
      ([settings from Infisical](./dokploy-deploy.md#settings-from-infisical)).
      Make new client secrets for its machine identities, and for the login of
      the signing keys, and remove the old ones: the old server had them.
6. For the apps that use Doppler, make a **new** service token for each and put it
   in Dokploy as `DOPPLER_TOKEN`. Then revoke the old ones, for the same reason.
7. The Redis password is new too: put it in Dokploy, and in `REDIS_URL` where the
   settings of that environment are (Infisical or Doppler).

### 3. The addresses

1. Point the DNS records of all domains to the new server. Do this before the
   first deploy: the certificates are only made once the domain arrives here.
2. Look for the old address in everything that lets the server in by address,
   such as a firewall, the network restrictions of Supabase or a private
   network.

### 4. The apps, in this order

Production first, staging when production runs. Deploy one at a time, and go on
when its test passes. `/health` answers with the commit that runs.

| | App | It works when |
|---|---|---|
| 1 | InfluxDB | `scripts/influx-setup.sh prod` makes the buckets and prints a token. Put it as `INFLUXDB_TOKEN` where the settings are |
| 2 | ws-server | `/health` answers |
| 3 | rest-api | `/health` answers |
| 4 | workflow-engine, with its Redis | Dokploy shows both as healthy ([setup](./dokploy-deploy.md#workflow-engine)) |
| 5 | streamwizard-bot | A chat command gets its answer in a Twitch chat |
| 6 | web-streamwizard | You can sign in with Twitch and the dashboard loads |
| 7 | web-overlay | An overlay in OBS or a browser reacts to a test alert |
| 8 | Loki ([setup](./dokploy-deploy.md#service-logs)) | Dokploy shows Loki and Alloy as running |
| 9 | web-admin | You can sign in |
| 10 | discord-bot | `/ping` answers in Discord |
| 11 | obs-auto-switcher | Dokploy shows it as healthy |
| 12 | Telegraf ([setup](../infra/telegraf/host/README.md)). First read below this table | The Apps page in the admin app shows every app above as running |
| 13 | alert-worker | It is healthy, and the Alerts page in the admin app shows no app as down |

The apps can have other service names on the new server. Before you deploy
Telegraf, compare `docker service ls` with
[`apps.star`](../infra/telegraf/host/apps.star), and get the new names on `main`.
An app that isn't in that file has no charts, and no alert when it stops.

Then start the workflow **Check Deploy** by hand on `production`. It checks that
every app it can reach runs the newest version. At last, let a workflow run from
a chat command and look at its history: that goes through the bot, Redis, the
engine, the database and the overlays at once.

### 5. Afterwards

- Set up the two exports above again, and the volumes for
  [starting without Doppler](./dokploy-deploy.md#starting-while-doppler-doesnt-answer).
- Add the time it took to the table below, and repair what was wrong on this
  page.

## How long it takes

Try this page once on an empty test server, with staging's settings, and write
down what you found. A page nobody tried is a guess.

| Date | What | Time | What was missing here |
|---|---|---|---|
| | Not tried yet | | |
