# Docker for StreamWizard Live

| Folder | What it's for |
|---|---|
| [`full-stack/`](./full-stack) | Everything on one computer: the apps, the ingest server and cloud OBS |
| [`ingest/`](./ingest) | The image of the ingest server. `docker-compose.local.yml` is for testing with a phone, `node/` is for a real server |
| [`switcher/`](./switcher) | The image of the auto switcher |
| [`plugin-test/`](./plugin-test) | A separate ingest server for testing the OBS plugin |
| [`rig/`](./rig) | Throwaway test setups. Start them with `scripts/dev/rig.sh` |

## Start everything

```bash
infra/docker/full-stack/up.sh
```

This needs a running local database (`supabase start`) and Doppler, so for now it only works for the StreamWizard team. The top of [`up.sh`](./full-stack/up.sh) lists what else it needs. To stop it:

```bash
infra/docker/full-stack/up.sh down
```

Images are always built from the main folder of the repo:

```bash
docker build -f infra/docker/switcher/Dockerfile -t swl-switcher:local .
```

Step by step, with a phone: [local development](../../docs/live/dev/local-development.md).
