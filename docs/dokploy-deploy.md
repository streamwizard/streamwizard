# Dokploy deployment settings

On staging, Dokploy builds none of the apps: it downloads their
[images from GitHub](#images-from-github). On production you
[change the apps over](#changing-over-on-production) one at a time. Until then
Dokploy builds an app, from the branch `production`. The build settings below are
for an app that Dokploy builds.

All app Dockerfiles in this monorepo expect the **Docker build context to be the
repository root** (`.`), because they install the whole Bun workspace and copy
shared `packages/`. If an app's context is scoped to its own folder, `bun install`
fails to resolve the `@repo/*` workspace packages:

```
error: Workspace dependency "@repo/supabase" not found
Searched in "./*"
```

## Required settings per app

Two different Dokploy fields, on two different tabs, control the build root.
Both must point at the repository root, **not** the app folder:

| Tab            | Field               | Value                          |
| -------------- | ------------------- | ------------------------------ |
| Git / Provider | **Build Path**      | `/`                            |
| Build          | **Docker Context Path** | `.`                        |
| Build          | **Docker File**     | `apps/<app-name>/Dockerfile`   |

> ⚠️ The most common mistake: **Build Path** (Git/Provider tab) is left pointing
> at `/apps/<app-name>`. When that happens, Dokploy resolves the build context
> *and* the Dockerfile path inside the app folder, so `packages/` is never sent
> to the build and `bun install` fails with "Workspace dependency not found".
> Setting Docker Context Path alone does not fix it: check Build Path too.

Examples:

| App              | Docker File                          |
| ---------------- | ------------------------------------ |
| discord-bot      | `apps/discord-bot/Dockerfile`        |
| obs-auto-switcher | `infra/docker/switcher/Dockerfile` ([how to change over](./auto-switcher-changeover.md)) |
| rest-api         | `apps/rest-api/Dockerfile`           |
| streamwizard-bot | `apps/streamwizard-bot/Dockerfile`   |
| ws-server        | `apps/ws-server/Dockerfile`          |
| web-overlay      | `apps/web-overlay/Dockerfile`        |
| web-streamwizard | `apps/web-streamwizard/Dockerfile`   |
| web-admin        | `apps/web-admin/Dockerfile`          |
| alert-worker     | `apps/alert-worker/Dockerfile`       |

The workflow engine is an app too, with its Redis in a Compose service: see "Workflow engine" below.

The Dockerfile path is relative to the context root, so it keeps its folders
(`apps/<app-name>/`) even though the context is `.`. These paths are about to
change: see [the two shared Dockerfiles](#changing-over-to-the-two-shared-dockerfiles).

## How to confirm the context is correct

In the build log, check the context transfer near the top:

- ✅ Correct (repo root): `transferring context: <several> MB` and the
  `.dockerignore` load shows a few hundred bytes (the repo-root `.dockerignore`).
- ❌ Wrong (app folder): `transferring context: ~68 kB` and `.dockerignore`
  shows `2B`: the context is the app directory and `packages/` is missing.

## Changing over to the two shared Dockerfiles

Nine apps have a Dockerfile of their own, and those are copies of two:
`infra/docker/service.Dockerfile` for the services and
`infra/docker/web.Dockerfile` for the web apps. The build argument `APP` says
which app to build. The [images from GitHub](#images-from-github) come from the two
shared files. An app that Dokploy builds on production uses its own file until you
change it, and this is how, one app at a time. The image stays the same, so nothing
changes for users. An app that gets its image from GitHub can skip this.

| App | Docker File | Build argument |
| --- | --- | --- |
| alert-worker | `infra/docker/service.Dockerfile` | `APP=alert-worker` |
| discord-bot | `infra/docker/service.Dockerfile` | `APP=discord-bot` |
| rest-api | `infra/docker/service.Dockerfile` | `APP=rest-api` |
| streamwizard-bot | `infra/docker/service.Dockerfile` | `APP=streamwizard-bot` |
| ws-server | `infra/docker/service.Dockerfile` | `APP=ws-server` |
| web-admin | `infra/docker/web.Dockerfile` | `APP=web-admin` |
| web-overlay | `infra/docker/web.Dockerfile` | `APP=web-overlay` |
| web-streamwizard | `infra/docker/web.Dockerfile` | `APP=web-streamwizard` |
| workflow-engine | `infra/docker/service.Dockerfile` | `APP=workflow-engine` |

**The order.** `alert-worker` first, then `web-admin`, and when both run well, the
others. The two files have to be on the branch `production`, so that is after they
were in a release.

**For each app:**

1. **Environment** tab > **Build-time Arguments**: add the line `APP=…` from the
   table. Leave what is there, such as `DOPPLER_TOKEN`. Save. The old Dockerfile
   ignores it, so a deploy at this moment does no harm.
2. **Build** tab > **Docker File**: the path from the table. Build Path (`/`) and
   Docker Context Path (`.`) stay as they are. Save.
3. Does the app have watch paths? Paste its line from
   [`watch-paths.txt`](../infra/dokploy/watch-paths.txt) again: the new file is in
   it.
4. Press **Deploy**. The build log says `load build definition from
   service.Dockerfile` (or `web.Dockerfile`) and copies `/app/apps/<app>` with the
   name of this app. Then check that the app works and is healthy.

Without `APP`, or with a name that doesn't exist, the build stops and the version
that runs keeps running. With the name of *another* app it builds that app, so
check the name in step 4.

**To go back:** set **Docker File** to `apps/<app>/Dockerfile` again and deploy.
`APP` can stay. Do this too before you bring back a version from before these two
files.

### When every app has changed over

That is: each app on production builds from a shared file, or gets its image from
GitHub. Then the nine files can go, in one pull request. `git grep -E 'apps/.+/Dockerfile'` finds what else uses them: the workflows that
build images, the local stacks, the checks in `.github/scripts` and this page.
The Compose files of the local stacks start a web app with
`bun apps/<app>/server.js`. In an image from the shared file that is
`bun server.js`.

## Which version runs

Every app's health answer names the commit its image was built from:

```bash
curl https://streamwizard.org/api/health   # {"ok":true,"commit":"1664447f…"}
```

The build reads it from the checkout (`scripts/docker/source-commit.sh`), so
Dokploy needs no setting for it. `"unknown"` means the build got no git data.

The site and the admin app also have `/api/health/ready`. It says whether the
app reaches the database and rest-api:
`{"ready":false,"checks":{"database":false,"rest-api":true}}`. The alert
`probe.app_not_ready` reads it. Don't use it as a Docker healthcheck: a restart
doesn't bring a database back.

After each push to `production`, the workflow **Check Deploy** waits up to an
hour until the apps answer with the new commit. It turns red and names the app
when one keeps running an older version: look at that app's job in **App Images**,
and at its last deploy in Dokploy. An app that never answers is only a warning, but when it could check no
app at all the run is red too: open the site yourself. To check staging, start
the workflow by hand on the branch `staging`.

It knows the addresses of the site, the overlays and the admin app. Other apps
that can be reached from the internet are added in the GitHub environment
`deploy-check`, in the secret `PRODUCTION_HEALTH_URLS` (or
`STAGING_HEALTH_URLS`), one per line:

```
rest-api https://…/health
ws-server https://…/health
```

Apps without an address are listed in the run as not checked. The addresses are
never printed.

An app that keeps an older commit is fine when nothing it is made of changed
since. That happens with an image from GitHub, and once its watch paths are set, see
below. After going back it names the commit of the image from before.

## Images from GitHub

The workflow **App Images** builds the apps after each push to `staging` or
`production` and puts the images on GHCR. Dokploy then only downloads them, and only
for the apps whose files changed. The images are private, and each environment has
its own: `<app>-staging` and `<app>-production`.

On staging it does this for every app. On production only for the apps in the
repository variable `PRODUCTION_IMAGES`. Dokploy builds the others itself, and
without that variable the workflow does nothing there.

**An image has to be there, and be private, before its first build.** An image that
a workflow makes is as public as the repository, and GitHub can't make a public one
private again. The workflow checks it and builds nothing otherwise. Per app:

1. Push an empty image with the tag `private`, from your own computer and with your
   own login (it needs `write:packages`). Don't give it a label with the address of
   the repository.
2. On GitHub, the package > Package settings: change **Internal** to **Private** if
   it says that, and never pick **Public**. For staging, add this repository under
   **Manage Actions access** with the role **Write**. For production, leave that
   empty: those images are pushed with a token that only the branch `production` has
   (`GHCR_PUSH_TOKEN`, below).

**Dokploy needs a login to download them**, once for all apps: Settings > Registry,
address `ghcr.io`, your GitHub name, and a personal access token (classic) that can
only do `read:packages`. When that token ends, new images don't arrive and the apps
keep running the version they have.

### Changing over on staging

One app at a time:

1. In Dokploy, the app > **General** > Provider **Docker**: image
   `ghcr.io/streamwizard/<app>-staging:edge`. No username or password: Dokploy
   uses the login above. Leave **Autodeploy** on. Save and deploy.
2. Copy the webhook address from the app's **Deployments** tab.
3. In Infisical, environment `staging`, folder `/github/app-images`: in the secret
   `DEPLOY_HOOKS`, add a line with the name of the app, a space and that address.
   Whoever has the address can start a deploy, so it is a secret. The names are
   the ones in the workflow. Infisical puts it in the GitHub environment
   `app-images`, which only the branch `staging` can use.

An app without a line there gets an image and no deploy.

### Changing over on production

**Once, before the first app.** The files of this workflow have to be on the branch
`production`, so after they were in a release. Keep this order:

1. On GitHub: Settings > Environments > New environment, `app-images-production`.
   Under **Deployment branches and tags**, choose **Selected branches and tags** and
   add only the branch `production`. No reviewers: the release was approved already.
2. In Infisical, environment `prod`, make the folder `/github/app-images`, and a sync
   from it to that GitHub environment, like the one for staging. It holds:
   - `DEPLOY_HOOKS`: leave it out until step 5 of the first app.
   - `GHCR_PUSH_TOKEN`: a personal access token (classic) that can only do
     `write:packages`. Without it nothing is built for production.
   - `SENTRY_AUTH_TOKEN`.
   - The settings of the web apps, with the values of production: the same names as in
     staging's folder.
   - Only when needed: `MORE_BUILD_ARGS` and `SERVER_ACTIONS_KEY_…`, see
     [The web apps](#the-web-apps).

**For each app.** `alert-worker` first, then `web-admin`, and when both run well, the
others. Not during a release, and do steps 4 and 5 right after each other: in between,
nobody deploys the app.

1. Make the private package `<app>-production`, with the tag `private`, as described
   above. Give this repository no access to it.
2. On GitHub: Settings > Secrets and variables > Actions > **Variables**, the
   repository variable `PRODUCTION_IMAGES`: add the name of the app. The names have a
   space between them: `alert-worker web-admin`. From now on the app gets an image
   with each release that changes it. Dokploy keeps building and deploying the app.
3. Start **App Images** by hand and choose the branch `production`. The job of the app
   is green and says that there is a new image. Apps that changed over before are left
   alone.
4. In Dokploy, the app > **General** > Provider **Docker**: image
   `ghcr.io/streamwizard/<app>-production:edge`. No username or password. Leave
   **Autodeploy** on. Save and deploy. From here Dokploy doesn't build it anymore.
   Check that the app works and is healthy.
5. Copy the webhook address from the app's **Deployments** tab. In Infisical, `prod`,
   `/github/app-images`: add a line to `DEPLOY_HOOKS` with the name of the app, a space
   and that address. Never do this before step 4: Dokploy would then deploy the app
   twice, from its own build and once more for the address.
6. When the secret is on GitHub, start **App Images** by hand on `production` again.
   The job says `Dokploy deploys <app>.`, and Dokploy shows a new deploy. Now the
   address works too, and the next release does it by itself. Does it say that the app
   didn't change? Then it ran on these images before: start the job of this app again.

**Nothing waits for the migrations here.** The release merges a commit into the branch
`production` when its migrations are done, and only then App Images starts.

**To let Dokploy build an app again:** remove its line from `DEPLOY_HOOKS` and its name
from `PRODUCTION_IMAGES`, then set Provider **GitHub** with the branch `production` and
deploy. Do this too before you go back to a version from before App Images worked for
production: [going-back.md](./going-back.md#bring-back-the-old-apps).

### Staging waits for its migrations

**The database goes first.** The images are built right away, but an app is only
deployed once **Deploy Staging Database Migrations** is green for the same commit.
Nothing has to be set for that. An app that didn't change doesn't look at it. Of
all the runs for a commit, the one that started last counts, also one started by
hand.

- **When the migrations are red,** the jobs of the apps that changed are red too,
  with a link to that run, and staging keeps the version it has. Fix it with a new
  commit: its run deploys them. Or start the migrations by hand on `staging`, with
  `include_all` when an older migration came in later. When they are green, start
  the failed jobs of App Images again.
- **When the migrations take longer than fifteen minutes,** the jobs stop. Start
  them again when the migrations are done.
- **When the log says that the migrations never ran,** start them by hand on
  `staging`. With nothing new to apply they change nothing.

### Going back, and doing it again

- **To go back to an earlier version:** put its tag in the image field, such as
  `sha-<commit>`, and deploy. The package on GitHub lists the tags, and an app's
  [health answer](#which-version-runs) names the commit of the image it runs. New
  images then don't reach the app until it says `edge` again. For a whole release on
  production, use [going-back.md](./going-back.md).
- **When Dokploy didn't take a deploy,** the job is red and the next run tries
  again, also when the app didn't change in between. The tag `deployed` is the last
  image Dokploy said yes to.
- **When the registry doesn't answer,** the workflow asks a few times, then the job
  is red with the error in its log. Start that job again.
- **To deploy one app again:** start its job again in the newest run. An older run
  leaves it to the newest one.
- **To deploy every app again:** start the workflow by hand on `staging`. On
  `production` that only builds and deploys what is missing, so it doesn't restart
  apps that are fine.
- **To let Dokploy build again:** Provider **GitHub**, and remove its line from
  `DEPLOY_HOOKS`. For production, see [above](#changing-over-on-production).
- The settings don't change: they come from the app's **Environment** when it
  starts. The Build tab and watch paths do nothing with an image.

### The web apps

These also need settings while they build, and those end up in the pages. They are
secrets of the environment on GitHub: `app-images` for staging and
`app-images-production` for production. Infisical fills them in, from the folder
`/github/app-images` of `staging` and of `prod`. The names are in the workflow. After a
change there, start the workflow by hand on that branch: a changed setting makes a new
image.

Two of them are optional, and staging can do without:

- `MORE_BUILD_ARGS`: other `NEXT_PUBLIC_*` settings that the environment has, one
  `NAME=value` per line. All three web apps get them. `infra/docker/web.Dockerfile`
  lists the names. **Before a web app on production changes over,** compare that list
  with the build arguments it has in Dokploy, or with Doppler when it still has a
  `DOPPLER_TOKEN`. A setting that is forgotten here is missing from the pages.
- `SERVER_ACTIONS_KEY_WEB_STREAMWIZARD`, `SERVER_ACTIONS_KEY_WEB_ADMIN` and
  `SERVER_ACTIONS_KEY_WEB_OVERLAY`: the [server actions key](#server-actions-key-web-streamwizard-web-admin-web-overlay)
  of each app. When the app has that key in Dokploy or Doppler now, put the same value
  here before it changes over.

The image of a web app must never be public, also not for production: that key is in it.

## Rebuild only what changed

Without watch paths Dokploy builds every app again on every push. With them it
only builds an app when a file changed that ends up in its image: the app
itself, the shared packages it uses, the lockfile and a few root files. This is only for
an app on production that Dokploy builds. For an app with an image from GitHub, App
Images looks at the same files and Dokploy ignores its watch paths.

[`infra/dokploy/watch-paths.txt`](../infra/dokploy/watch-paths.txt) has the line
for each app. Start with one app:

1. App > **General** > **Watch Paths**: paste its line as one path, then
   **Save**.
2. Release something that doesn't touch the app. It shouldn't deploy. Then
   something that does, preferably a change that only **adds** a file. The
   lines were tried with Dokploy 0.31; an older version may only look at files
   that changed.
3. Do the other apps.

Dokploy writes nothing back to the repository, so when a pull request changes
`watch-paths.txt`, change the same line in Dokploy after the merge, for each app that
Dokploy still builds. CI fails when the file is out of date:
`.github/scripts/app-paths.sh --watch` makes it again. To see the paths of one app:
`.github/scripts/app-paths.sh rest-api`.

Two things don't start a build, so press **Deploy** yourself:

- A new value in Doppler or Infisical that a web app needs while it is built,
  such as a `NEXT_PUBLIC_` one.
- A revert in Dokploy itself, or a build that failed. The next push only builds
  the app again when it touches the app.

## Disk: old images, build cache and logs

Every deploy leaves an image behind, and the logs of a container have no maximum
size by default. Set up both once per server. A new server needs more than this:
[Rebuilding the web server](./rebuild-server.md).

**Clean up every week.** [`infra/dokploy/clean-up.sh`](../infra/dokploy/clean-up.sh)
removes stopped containers of earlier versions, images without a name that
nothing uses, and build cache that wasn't used for two days. It never touches
volumes, running containers or images with a name.

1. Copy it to the server as `/usr/local/bin/streamwizard-clean-up`, with
   `chmod 755`.
2. Run `streamwizard-clean-up`. Without `--yes` it only shows what it would
   remove. Read the list.
3. Run it on a schedule, in `/etc/cron.d/streamwizard-clean-up`:

   ```
   23 4 * * 1 root /usr/local/bin/streamwizard-clean-up --yes 2>&1 | logger -t streamwizard-clean-up
   ```

   `journalctl -t streamwizard-clean-up` shows what it did.

**Give the logs a maximum.** Add this to `/etc/docker/daemon.json`, next to what
is there already:

```json
{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "3" } }
```

Check it with `dockerd --validate --config-file /etc/docker/daemon.json`, then
`systemctl restart docker`. That stops every app for a moment, so pick a quiet
one. The maximum counts for containers made after it: deploy each app once, and
make the containers of Dokploy itself again with its next update.

## Settings from Infisical

Each app gets its settings from Doppler while it has a `DOPPLER_TOKEN`. Without
one it uses what is in its **Environment** in Dokploy, and Dokploy can fill that
in from Infisical. That takes Dokploy 0.31 or newer, which can also read folders.

1. **Settings > Secrets** > Add provider, once per environment: Infisical, with
   the project, the environment, path `/` and a machine identity that can only
   read. Then assign it to the project the apps are in.
2. App > **Environment**: one line for each setting the app reads. The names are
   in its `env.ts`:

   ```
   SUPABASE_URL=${{vault.<provider>.supabase:SUPABASE_URL}}
   TOKEN_ENCRYPTION_KEY=${{vault.<provider>.TOKEN_ENCRYPTION_KEY}}
   ```

   The first one is in the folder `/supabase`, the second one in the main folder.
   Leave a setting out when Infisical doesn't have it: a name that isn't there
   stops the deploy.
3. Remove `DOPPLER_TOKEN` and deploy. To go back, put it in again and deploy: the
   settings of Doppler win.

- Dokploy gets the values when it deploys. After a change in Infisical, deploy
  the apps that use it. A restart uses the values of the last deploy, so the app
  also starts when Infisical doesn't answer, and needs no volume for that.

**The web apps** also need settings while they build, because those end up in the
pages. Same app > **Environment** tab, with the `DOPPLER_TOKEN` there removed too:

- **Build arguments**, for each of the three apps:

  ```
  APP_ENV=${{vault.<provider>.NODE_ENV}}
  SUPABASE_URL=${{vault.<provider>.supabase:SUPABASE_URL}}
  SUPABASE_PUBLIC_KEY=${{vault.<provider>.supabase:SUPABASE_PUBLIC_KEY}}
  WS_SERVER_URL=${{vault.<provider>.urls:WS_SERVER_URL}}
  SENTRY_DSN=${{vault.<provider>.web-admin:SENTRY_DSN_WEB_ADMIN}}
  NEXT_PUBLIC_BASE_URL=${{vault.<provider>.urls:NEXT_PUBLIC_BASE_URL}}
  NEXT_PUBLIC_OVERLAY_URL=${{vault.<provider>.urls:NEXT_PUBLIC_OVERLAY_URL}}
  NEXT_PUBLIC_CDN_URL=${{vault.<provider>.urls:NEXT_PUBLIC_CDN_URL}}
  NEXT_PUBLIC_POSTHOG_KEY=${{vault.<provider>.posthog:NEXT_PUBLIC_POSTHOG_KEY}}
  ```

  `SENTRY_DSN` is the one of the app itself. Add each other `NEXT_PUBLIC_*` setting
  that Infisical has: the Dockerfile lists them. Don't forget `APP_ENV`: without it
  the app thinks it is production. With it, the build stops when one of the others
  is missing (not for `SENTRY_DSN` and `NEXT_PUBLIC_POSTHOG_KEY`).
- **Build-time secrets:** `SENTRY_AUTH_TOKEN`, to upload the source maps. Never as
  a build argument: those stay readable in the image.
- With a `DOPPLER_TOKEN` in the build arguments, the values of Doppler win.
- After a change of one of these settings, deploy the app: a restart keeps the
  old pages.

## Starting while Doppler doesn't answer

Each app with a `DOPPLER_TOKEN` gets its settings from Doppler when it starts
(`doppler run`). It keeps the last ones in an encrypted file, in
`/home/bun/.doppler/fallback`, and starts with those when Doppler gives an error
or no answer. That takes 10 to 70 seconds longer than a normal start.

The file is part of the container, and Dokploy makes a new container after a
crash and for every deploy. So give each app a volume there, once it has been
deployed with a version of its Dockerfile that makes this folder:

1. App > **Advanced** > **Volumes** > Add volume, type **Volume Mount** (not a
   bind mount: that folder would belong to root).
2. Volume name `<app>-<environment>-settings`, for example
   `rest-api-production-settings`. Mount path `/home/bun/.doppler/fallback`.
3. Deploy the app.

The workflow engine is an app, so it needs this volume too. Only
`infra/workflow-engine/docker-compose.yml`, for a server without Dokploy, has it
already.

- Every normal start refreshes the file. A setting that was changed while
  Doppler didn't answer is used from the next normal start.
- The key of the file comes from the app's `DOPPLER_TOKEN`. After a change of
  the token the app needs one normal start.
- A token that was withdrawn stops the app from starting, and removes the file.
- `Unable to write to fallback file` in the log of an app means that the volume
  has the wrong owner. The app runs, but keeps nothing.
- An older version, whose Dockerfile doesn't make this folder yet, doesn't start
  with the volume (`permission denied` on `.doppler.yaml`). Remove the volume
  from the app before you go back to one.
- The build of a web app has no such copy: with a `DOPPLER_TOKEN` in its build
  arguments it needs Doppler to answer.

To test an image: `scripts/docker/doppler-fallback.test.sh <image>`.

## Server actions key (web-streamwizard, web-admin, web-overlay)

`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` keeps Next.js server action ids the same
from build to build. Without it every build makes a new key, and a tab that was
open during a deploy can't save anymore until it is reloaded. The variable is
optional: a build without it works as before.

Make one key per app and per environment. Never share one between apps:

```bash
openssl rand -base64 32
```

Then set it in **one** of these places:

1. **Dokploy build secret** (Environment tab, build-time secrets, *not* build
   arguments) with the id `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, from Infisical:
   `${{vault.<provider>.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY}}`. By hand it is:

   ```bash
   docker build --secret id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY -f apps/web-admin/Dockerfile .
   ```

   Next writes the key into the server files of the build, so the server doesn't
   need it at runtime.

2. **Doppler**, in that app's config, for an app that still has a `DOPPLER_TOKEN`.
   The Dockerfile runs both the build and the server under `doppler run`, so this
   covers both.

If both are set, Doppler's value wins, at build and at runtime.

- [Images from GitHub](#the-web-apps) get the key from a secret with a name per app,
  such as `SERVER_ACTIONS_KEY_WEB_ADMIN`. Without it each new image has a key of its
  own. The app must not have another key in its **Environment** or in Doppler then.
- Docker doesn't rebuild a cached layer because a secret or a Doppler value
  changed. Deploy a new commit, or build without cache, after adding the key.
- The first deploy with the key still gives every action a new id. Tabs stay
  usable from the deploy after that.
- To change the key, change it and deploy. Don't only restart the container: the
  running server would then use another key than its build. Tabs open at that
  moment need a reload.
- The key ends up inside the built image, as the generated one always did.
  Treat images as private.
- The apps' env check refuses a value that isn't base64 of 16, 24 or 32 bytes,
  and the app doesn't work until it is fixed.

## Workflow engine

The engine is an app, like the others. Its Redis is a Compose service, so a new
version of the engine leaves Redis alone. streamwizard-bot, rest-api and
discord-bot put events in that Redis, so they need to reach it. Production and
staging share the server; each has a network and a Redis of its own.

For staging (production is the same with `prod` and branch `production`):

1. In Dokploy, make an overlay network `workflows-staging` that is internal and
   attachable.
2. Make the metrics bucket: `scripts/influx-setup.sh staging`. It prints a new
   token when the current one can't read the new bucket. Save that one as
   `INFLUXDB_TOKEN` first: the admin graphs of Twitch and Supabase calls read
   every app's bucket at once, and fail without it. Until then, leave the three
   `INFLUXDB_*` settings out of the engine: it then sends no metrics.
3. Where the settings are (Infisical, or Doppler for production):
   - `REDIS_PASSWORD`: a new one, `openssl rand -hex 32`.
   - `REDIS_URL`: `redis://:<REDIS_PASSWORD>@workflow-redis-staging:6379`. The
     engine, streamwizard-bot, rest-api and discord-bot read it.
4. A new **Compose** service: this repo, branch `staging`, compose path
   `infra/workflow-engine/docker-compose.dokploy.yml`. Under **Environment**:
   `APP_ENV=staging` and `REDIS_PASSWORD`. Deploy it.
5. A new app `workflow-engine`, with its image from GitHub
   ([Images from GitHub](#images-from-github)) and the settings of its `env.ts`.
   `ASSET_CDN_URL` is the value of `NEXT_PUBLIC_CDN_URL`. Under **Advanced**: join
   `workflows-staging` next to `dokploy-network`, and a stop grace period of 30
   seconds, so it finishes its jobs before a new version. No domain. Deploy it.
6. streamwizard-bot, rest-api and discord-bot, each: join `workflows-staging` next
   to `dokploy-network`, add `REDIS_URL` and deploy. Type a chat command that
   starts a workflow and look at its history. When discord-bot starts without
   `REDIS_URL` it says so in its log: everything else works, but nothing in
   Discord starts a workflow.
7. Add the engine's name to `infra/telegraf/host/apps.star` and redeploy the
   Telegraf of the server. The admin page Apps then lists `workflow-engine` and
   `workflow-redis` for this environment, and the alert "App down" watches them.

`docker-compose.yml` in the same folder is the engine and Redis in one, for a
server without Dokploy.

## Service logs

Grafana Loki keeps the logs of rest-api, ws-server and the auto switcher for 30
days, and Alloy brings them in. The admin app shows them in the **Server logs**
tab of a Live diagnostics bundle. One Compose service per environment
(`infra/loki`): Loki has no login, so staging's admin must not reach the logs of
production.

For staging (production is the same with `prod` and branch `production`):

1. In Dokploy, make an overlay network `logs-staging` that is attachable.
2. A new **Compose** service: this repo, branch `staging`, compose path
   `infra/loki/docker-compose.yml`, with `APP_ENV=staging` under **Environment**.
   Deploy it.
3. The admin app: join `logs-staging` next to `dokploy-network`, and set
   `LOKI_URL=http://loki-staging:3100`. Deploy it.

No other app joins that network. After an app is recreated in Dokploy its name
changes: update its row in `infra/loki/config.alloy` and in
`infra/telegraf/host/apps.star`, then deploy both.

The logs of the ingest and OBS servers are not in it: those are other machines.

## How many copies each app may run

Run every backend service as **one** copy unless this table says otherwise.
Dokploy may run old and new side by side for a few seconds during a deploy;
the apps below survive that, but not a second copy that stays.

| App | Copies | Why |
| --- | --- | --- |
| web-streamwizard, web-admin, web-overlay | Several | No state between requests. In-process caches and rate limits are per copy, so N copies allow N times each limit. |
| streamwizard-bot | Several, split by shard | Each copy needs its own `EVENTSUB_SHARD_IDS` out of `EVENTSUB_SHARD_COUNT`. A Twitch conduit shard follows the newest websocket, so two copies with the same shards keep taking it from each other. The bot asks Twitch every three minutes whether its shards are still on its own sockets, and takes back one that isn't. |
| rest-api | One | Its jobs (viewer counts, token checks, live-role sweep, backups, CMS schedule, asset reconcile) start in every copy, and the EventSub duplicate check is in memory. |
| ws-server | One | Overlay rooms live in memory: an event that reaches one copy never reaches overlays connected to the other. |
| discord-bot | One | Each copy would get every Discord event (activity counted twice, welcomes sent twice). Several copies need Discord sharding first. |
| obs-auto-switcher | One | Its timers live in memory; two copies would both switch the same scenes. ws-server reports two that both act (`consumers.double`); a second one in test mode is fine. |
| alert-worker | One | A database lock stops two passes from overlapping, but two copies tick twice as often, so rules with `forTicks` fire sooner than set. |
| workflow-engine | Any number | Every job is claimed by one of them. They share one Redis. |

Change this table in the same PR that makes an app safe for more copies.
