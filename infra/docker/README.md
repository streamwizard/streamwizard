# Docker for StreamWizard Live

| Folder | What it's for |
|---|---|
| [`full-stack/`](./full-stack) | Everything on one computer for tests with a phone over the internet: a tunnel, logs and a second ingest server |
| [`ingest/`](./ingest) | The image of the ingest server. `docker-compose.local.yml` is for testing with a phone, `node/` is for a real server |
| [`switcher/`](./switcher) | The image of the auto switcher |
| [`plugin-test/`](./plugin-test) | A separate ingest server for testing the OBS plugin |
| [`rig/`](./rig) | Throwaway test setups. Start them with `scripts/dev/rig.sh` |

## Start everything

To work on the apps, use [`infra/dev-stack`](../dev-stack/README.md): `bun run stack:dev`. The stack here is for tests with a phone over the internet:

```bash
infra/docker/full-stack/up.sh
```

This needs a running local database (`supabase start`) and our Infisical, so for now it only works for the StreamWizard team. The top of [`up.sh`](./full-stack/up.sh) lists what else it needs. To stop it:

```bash
infra/docker/full-stack/up.sh down
```

Images are always built from the main folder of the repo:

```bash
docker build -f infra/docker/switcher/Dockerfile -t swl-switcher:local .
```

Step by step, with a phone: [local development](../../docs/live/dev/local-development.md).

## The apps on the web server

`service.Dockerfile` builds any of the Bun services and `web.Dockerfile` any of the Next.js apps. `APP` says which:

```bash
docker build -f infra/docker/service.Dockerfile --build-arg APP=rest-api -t rest-api:local .
```

They take the place of the `Dockerfile` in each app's own folder, one app at a time: [how to change over](../../docs/dokploy-deploy.md#changing-over-to-the-two-shared-dockerfiles).
