# obs-cloud-container

Headless OBS Studio container for StreamWizard cloud OBS. Each instance runs
its own Xvfb display, renders through the node's shared GPU X server
(VirtualGL), and streams its desktop and OBS audio to the browser with
[Selkies](https://github.com/selkies-project/selkies) over WebSocket.

## Build & run locally

```bash
SELKIES_BASIC_AUTH_PASSWORD=change-me docker compose up -d --build
```

Exposes:
- `8080`: Selkies web client and `/api/websockets` (basic auth, user `app`,
  password `SELKIES_BASIC_AUTH_PASSWORD`; plain HTTP, put TLS in front of it)
- `4455`: OBS websocket

In production obs-instance-manager reaches `8080` over the instance's own
Docker network only and adds the Authorization header itself, behind its
ticket-gated proxy.

## Viewer notes

- Audio: Selkies streams `obs_sink.monitor`. A source is heard in the viewer
  when its Audio Monitoring is set to "Monitor and Output" (Edit > Advanced
  Audio Properties).
- Video is encoded on the CPU (`SELKIES_USE_CPU` is locked on). NVENC stays
  reserved for OBS's own stream output.
- `SELKIES_*` env vars are forwarded to Selkies, except the ones the
  entrypoint fixes: auth, transport (WebSocket only, no switch to WebRTC),
  HTTPS, CPU encoding, client commands (off) and the file manager's folder (one
  that can't exist, so Selkies answers `409` to a screen recording).
  `entrypoint.test.sh` checks them.
- The pcmflux silence gate is patched off at build time (see `Dockerfile`);
  with it on, quiet OBS audio crackles in the browser.

## Sources

The image leaves out the OBS modules whose sources can't work in a headless
container: audio capture (ALSA, PulseAudio input/output, JACK), display and
window capture, and video capture devices (PipeWire, V4L2). Add Source offers
Browser, Color, Image, Image Slide Show, Media, Scene, Text, and whatever the
S3 plugins add (Source Clone). A scene collection that still has one of the
removed sources keeps it; OBS logs it as an unknown source type.

## OBS version

The image installs `obs-studio` from `ppa:obsproject/obs-studio`, which
keeps only its newest build. The build fails when that is not the OBS line
in the build arg `SUPPORTED_OBS` (now 32.2), the line the StreamWizard Live
plugin is built and tested for. Raise it only when the plugin has been
built and tested for the new line, on the same day as the plugin's own
`SUPPORTED_OBS`: see `plugins/obs/README.md`, "Moving to a new OBS
version".

## Image

Published to GHCR by `.github/workflows/obs-node-images.yml`:

```
ghcr.io/streamwizard/obs-cloud-container:latest       # production branch
ghcr.io/streamwizard/obs-cloud-container:edge         # staging branch
ghcr.io/streamwizard/obs-cloud-container:sha-<commit>
ghcr.io/streamwizard/obs-cloud-container:weekly-test  # every Monday, staging branch
```

The first three reuse layers. `obs-image-weekly.yml` builds the image every
Monday without a cache, so with that day's OBS, browser and Ubuntu packages,
and pushes it as `weekly-test` only. A failed build opens an issue. The run's
summary names the OBS version.

To put a weekly build live:

1. On a test node, set `OBS_INSTANCE_IMAGE` in `.env` to the
   `weekly-test` image and recreate the `api` container. Start an instance,
   open a page in the browser dock, add a browser source and go live.
2. Make that image `latest`, with an account that may push the package. New
   and restarted instances get it:

   ```bash
   docker buildx imagetools create \
     --tag ghcr.io/streamwizard/obs-cloud-container:latest \
     ghcr.io/streamwizard/obs-cloud-container:weekly-test
   ```

   A later release that changes this folder builds `latest` again, from
   cached layers. Do this again after it.

## Licence

MIT, except `plugin/` (an OBS plugin) and `rc.xml` (Openbox's default
configuration with our window rules added): both are GPL-2.0-or-later
(`plugin/LICENSE`).
